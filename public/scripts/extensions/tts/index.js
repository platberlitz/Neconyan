import { cancelTtsPlay, eventSource, event_types, getCurrentChatId, isStreamingEnabled, name2, saveSettingsDebounced, substituteParams } from '../../../script.js';
import { ModuleWorkerWrapper, extension_settings, getContext, renderExtensionTemplateAsync } from '../../extensions.js';
import { delay, escapeRegex, getBase64Async, getStringHash, onlyUnique, regexFromString } from '../../utils.js';
import { accountStorage } from '../../util/AccountStorage.js';
import { parseMessageSegments, filterTtsAsterisks, stripTtsTaggedBlocks, joinQuotedBlocks } from './lib/text-prep.js';
import { power_user } from '../../power-user.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { debounce_timeout } from '../../constants.js';
import { SlashCommandEnumValue, enumTypes } from '../../slash-commands/SlashCommandEnumValue.js';
import { enumIcons } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { POPUP_TYPE, callGenericPopup } from '../../popup.js';
import { applyLocale, localizeMessage, t } from '/scripts/i18n.js';
import { translate } from '../../i18n.js';
import { formatLocaleSlots } from '../../localization-format.js';
import { shownError } from '../../shown-error.js';
import { uiText } from '../../ui-text.js';
import { registerExtensionCapability } from '../../neconyan-conversation/extension-capabilities.js';
import { getCharacterChatName, getCharacterDisplayName } from '../../character-names.js';

const UPDATE_INTERVAL = 1000;
const wrapper = new ModuleWorkerWrapper(moduleWorker);
let ttsWorkerTimer = null;

function stopTtsWorker() {
    if (ttsWorkerTimer !== null) clearInterval(ttsWorkerTimer);
    ttsWorkerTimer = null;
}

function syncTtsWorker() {
    if (!extension_settings.tts.enabled || extension_settings.disabledExtensions?.includes('tts')) {
        stopTtsWorker();
        return;
    }
    // Keep narration moving in the background, but never wake a disabled feature.
    if (ttsWorkerTimer === null) ttsWorkerTimer = setInterval(() => void wrapper.update(), UPDATE_INTERVAL);
}

/**
 * Safely clones an object, with fallback for environments without structuredClone.
 * @param {any} obj - The object to clone
 * @returns {any} The cloned object
 */
function safeClone(obj) {
    try {
        return typeof structuredClone === 'function'
            ? structuredClone(obj)
            : JSON.parse(JSON.stringify(obj));
    } catch (error) {
        console.warn('TTS: Failed to clone object, using shallow copy', error);
        return { ...obj };
    }
}

/**
 * Sequential provider-load queue. Requests run in submission order, so the most
 * recent request always determines the final provider (A -> B -> A ends on A).
 * Only a request identical to the most recently queued one is deduplicated;
 * older same-provider promises are never reused across an interleaved request.
 */
function createTtsProviderLoadQueue(loadProvider) {
    let tail = Promise.resolve();
    let lastQueued = null;
    return function enqueueProviderLoad(provider) {
        if (lastQueued?.provider === provider) return lastQueued.promise;
        const promise = tail.catch(() => {}).then(() => loadProvider(provider));
        tail = promise;
        const entry = { provider, promise };
        lastQueued = entry;
        const clear = () => {
            if (lastQueued === entry) lastQueued = null;
        };
        promise.then(clear, clear);
        return promise;
    };
}

function createTtsVoiceMapInitializer(initialize) {
    let currentPromise = null;
    let unrestrictedRequested = false;
    let requestedSpeakers = new Set();
    return function requestVoiceMapInitialization(unrestricted = false, speakers = []) {
        unrestrictedRequested ||= Boolean(unrestricted);
        for (const speaker of Array.isArray(speakers) ? speakers : []) {
            const name = String(speaker || '').trim();
            if (name) requestedSpeakers.add(name);
        }
        if (!currentPromise) {
            currentPromise = (async () => {
                do {
                    const nextUnrestricted = unrestrictedRequested;
                    const nextSpeakers = [...requestedSpeakers];
                    unrestrictedRequested = false;
                    requestedSpeakers = new Set();
                    await initialize(nextUnrestricted, nextSpeakers);
                } while (unrestrictedRequested || requestedSpeakers.size > 0);
            })().finally(() => {
                currentPromise = null;
            });
        }
        return currentPromise;
    };
}

let voiceMapEntries = [];
let voiceMap = {}; // {charName:voiceid, charName2:voiceid2}
let lastChatId = null;
let lastMessage = null;
let lastMessageHash = null;
let periodicMessageGenerationTimer = null;
let lastPositionOfParagraphEnd = -1;
let activeNarrateButton = null;
let ttsShellInitializationPromise = null;
let ttsProviderReadinessPromise = null;
let audioQueuePumpPromise = null;
let ttsPlaybackEpoch = 0;
let ttsGenerationAbortController = null;
let unregisterTtsCapability = null;
let ttsSettingsVisibilityObserver = null;
let ttsDeferredProviderLoadStarted = false;

const DEFAULT_VOICE_MARKER = '[Default Voice]';
const DISABLED_VOICE_MARKER = 'disabled';
const LOCALIZED_DISABLED_VOICE_LABELS = new Set(['معطّل', '已停用', 'uitgeschakeld', 'deaktiviert', 'óvirkt', 'disabilitato', '비활성화됨', 'deshabilitado', 'вимкнено', 'đã tắt']);

function normalizeSavedVoiceId(voiceId, availableVoices = []) {
    if (typeof voiceId !== 'string') {
        return voiceId;
    }
    if (voiceId === DISABLED_VOICE_MARKER || voiceId === DEFAULT_VOICE_MARKER) {
        return voiceId;
    }
    const hasProviderVoice = Array.isArray(availableVoices) && availableVoices.some(voice => (typeof voice === 'string' ? voice : voice?.name) === voiceId);
    if (hasProviderVoice) {
        return voiceId;
    }
    const localizedDisabled = typeof localizeMessage === 'function' ? localizeMessage(DISABLED_VOICE_MARKER) : DISABLED_VOICE_MARKER;
    if (voiceId === localizedDisabled || LOCALIZED_DISABLED_VOICE_LABELS.has(voiceId)) {
        return DISABLED_VOICE_MARKER;
    }
    return voiceId;
}

export function getPreviewString(lang) {
    const previewStrings = {
        'en-US': 'The quick brown fox jumps over the lazy dog',
        'en-GB': 'Sphinx of black quartz, judge my vow',
        'fr-FR': 'Portez ce vieux whisky au juge blond qui fume',
        'de-DE': 'Victor jagt zwölf Boxkämpfer quer über den großen Sylter Deich',
        'it-IT': 'Pranzo d\'acqua fa volti sghembi',
        'es-ES': 'Quiere la boca exhausta vid, kiwi, piña y fugaz jamón',
        'es-MX': 'Fabio me exige, sin tapujos, que añada cerveza al whisky',
        'ru-RU': 'В чащах юга жил бы цитрус? Да, но фальшивый экземпляр!',
        'pt-BR': 'Vejo xá gritando que fez show sem playback.',
        'pt-PR': 'Todo pajé vulgar faz boquinha sexy com kiwi.',
        'uk-UA': 'Фабрикуймо гідність, лящім їжею, ґав хапаймо, з\'єднавці чаш!',
        'pl-PL': 'Pchnąć w tę łódź jeża lub ośm skrzyń fig',
        'cs-CZ': 'Příliš žluťoučký kůň úpěl ďábelské ódy',
        'sk-SK': 'Vyhŕňme si rukávy a vyprážajme čínske ryžové cestoviny',
        'hu-HU': 'Árvíztűrő tükörfúrógép',
        'tr-TR': 'Pijamalı hasta yağız şoföre çabucak güvendi',
        'nl-NL': 'De waard heeft een kalfje en een pinkje opgegeten',
        'sv-SE': 'Yxskaftbud, ge vårbygd, zinkqvarn',
        'da-DK': 'Quizdeltagerne spiste jordbær med fløde, mens cirkusklovnen Walther spillede på xylofon',
        'ja-JP': 'いろはにほへと　ちりぬるを　わかよたれそ　つねならむ　うゐのおくやま　けふこえて　あさきゆめみし　ゑひもせす',
        'ko-KR': '가나다라마바사아자차카타파하',
        'zh-CN': '我能吞下玻璃而不伤身体',
        'ro-RO': 'Muzicologă în bej vând whisky și tequila, preț fix',
        'bg-BG': 'Щъркелите се разпръснаха по цялото небе',
        'el-GR': 'Ταχίστη αλώπηξ βαφής ψημένη γη, δρασκελίζει υπέρ νωθρού κυνός',
        'fi-FI': 'Voi veljet, miksi juuri teille myin nämä vehkeet?',
        'he-IL': 'הקצינים צעקו: "כל הכבוד לצבא הצבאות!"',
        'id-ID': 'Jangkrik itu memang enak, apalagi kalau digoreng',
        'ms-MY': 'Muzik penyanyi wanita itu menggambarkan kehidupan yang penuh dengan duka nestapa',
        'th-TH': 'เป็นไงบ้างครับ ผมชอบกินข้าวผัดกระเพราหมูกรอบ',
        'vi-VN': 'Cô bé quàng khăn đỏ đang ngồi trên bãi cỏ xanh',
        'ar-SA': 'أَبْجَدِيَّة عَرَبِيَّة',
        'hi-IN': 'श्वेता ने श्वेता के श्वेते हाथों में श्वेता का श्वेता चावल पकड़ा',
    };
    const fallbackPreview = 'Neque porro quisquam est qui dolorem ipsum quia dolor sit amet';

    return previewStrings[lang] ?? fallbackPreview;
}

/**
 * Registers a TTS provider.
 * @param {string} name Name of the TTS provider to register.
 * @param {function} provider Provider class.
 */
export function registerTtsProvider(name, provider) {
    if (!name || typeof name !== 'string') {
        throw new Error(`TTS provider name ${name} is not a valid string.`);
    }
    if (!provider || typeof provider !== 'function') {
        throw new Error(`TTS provider ${name} is not a valid provider class.`);
    }
    if (ttsProviders[name]) {
        throw new Error(`TTS provider ${name} is already registered.`);
    }
    ttsProviders[name] = provider;
    console.info(`Registered TTS provider: ${name}`);
    const opt = $('<option />').val(name).text(name);
    if (name !== 'System') {
        opt.attr('data-i18n-ignore', '');
    }
    $('#tts_provider').append(opt);

    // Load if it was previously selected
    if (extension_settings.tts.currentProvider === name) {
        void loadTtsProvider(name).catch(error => console.error(error));
    }
}

const TTS_PROVIDER_MODULES = Object.freeze({
    AllTalk: () => import('./alltalk.js').then(module => module.AllTalkTtsProvider),
    Azure: () => import('./azure.js').then(module => module.AzureTtsProvider),
    Chatterbox: () => import('./chatterbox.js').then(module => module.ChatterboxTtsProvider),
    Chutes: () => import('./chutes.js').then(module => module.ChutesTtsProvider),
    'CosyVoice (Unofficial)': () => import('./cosyvoice.js').then(module => module.CosyVoiceProvider),
    Edge: () => import('./edge.js').then(module => module.EdgeTtsProvider),
    ElevenLabs: () => import('./elevenlabs.js').then(module => module.ElevenLabsTtsProvider),
    'Electron Hub': () => import('./electronhub.js').then(module => module.ElectronHubTtsProvider),
    'Google Translate': () => import('./google-translate.js').then(module => module.GoogleTranslateTtsProvider),
    'Google Gemini TTS': () => import('./google-native.js').then(module => module.GoogleNativeTtsProvider),
    GSVI: () => import('./gsvi.js').then(module => module.GSVITtsProvider),
    'GPT-SoVITS-Adapter': () => import('./gpt-sovits-adapter.js').then(module => module.GptSoVITSAdapterProvider),
    'GPT-SoVITS-V2 (Unofficial)': () => import('./gpt-sovits-v2.js').then(module => module.GptSovitsV2Provider),
    Kokoro: () => import('./kokoro.js').then(module => module.KokoroTtsProvider),
    MiniMax: () => import('./minimax.js').then(module => module.MiniMaxTtsProvider),
    Novel: () => import('./novel.js').then(module => module.NovelTtsProvider),
    OpenAI: () => import('./openai.js').then(module => module.OpenAITtsProvider),
    'OpenAI Compatible': () => import('./openai-compatible.js').then(module => module.OpenAICompatibleTtsProvider),
    Pollinations: () => import('./pollinations.js').then(module => module.PollinationsTtsProvider),
    SBVits2: () => import('./sbvits2.js').then(module => module.SBVits2TtsProvider),
    Silero: () => import('./silerotts.js').then(module => module.SileroTtsProvider),
    SpeechT5: () => import('./speecht5.js').then(module => module.SpeechT5TtsProvider),
    System: () => import('./system.js').then(module => module.SystemTtsProvider),
    'TTS WebUI': () => import('./tts-webui.js').then(module => module.TtsWebuiProvider),
    VITS: () => import('./vits.js').then(module => module.VITSTtsProvider),
    XTTSv2: () => import('./xtts.js').then(module => module.XTTSTtsProvider),
    Volcengine: () => import('./volcengine.js').then(module => module.VolcengineTtsProvider),
});

/** Loaders are kept distinct from third-party provider classes registered at runtime. */
const lazyTtsProviderLoaders = new WeakSet();

function createLazyTtsProviderLoader(name, importProvider) {
    // Deliberately not memoised: a failed module load must stay retryable.
    const loader = async () => {
        const Provider = await importProvider();
        if (typeof Provider !== 'function') {
            throw new Error(formatLocaleSlots(uiText('TTS provider ${0} did not load.'), name));
        }
        return Provider;
    };
    lazyTtsProviderLoaders.add(loader);
    return loader;
}

var _ttsProviders = null;
function getTtsProviders() {
    if (!_ttsProviders) {
        _ttsProviders = Object.fromEntries(Object.entries(TTS_PROVIDER_MODULES)
            .map(([name, importProvider]) => [name, createLazyTtsProviderLoader(name, importProvider)]));
    }
    return _ttsProviders;
}
// Proxy so existing code using ttsProviders[key], for...in and Object.entries still works.
// Built-in values are loaders until the provider is selected; third-party values stay classes.
const ttsProviders = new Proxy({}, {
    get(_, prop) { return getTtsProviders()[prop]; },
    set(_, prop, val) { getTtsProviders()[prop] = val; return true; },
    has(_, prop) { return prop in getTtsProviders(); },
    ownKeys() { return Reflect.ownKeys(getTtsProviders()); },
    getOwnPropertyDescriptor(_, prop) { return Object.getOwnPropertyDescriptor(getTtsProviders(), prop); },
});
let ttsProvider;
let ttsProviderName;


async function onNarrateOneMessage() {
    if (isTtsProcessing()) {
        resetTtsPlayback();
        resetNarrateButtonIcon();
        return;
    }

    audioElement.src = '/sounds/silence.mp3';
    const context = getContext();
    const id = $(this).closest('.mes').attr('mesid');
    const message = context.chat[id];

    if (!message) {
        return;
    }

    const started = await narrateTtsMessage(message, { messageId: Number(id), manual: true, force: true });
    if (!started) return;

    activeNarrateButton = $(this);
    activeNarrateButton.removeClass('fa-bullhorn').addClass('fa-stop');
}

async function onNarrateText(args, text) {
    if (!text) {
        return '';
    }

    audioElement.src = '/sounds/silence.mp3';

    if (extension_settings.tts.enabled) {
        await ensureTtsProviderLoaded();
    }

    // To load all characters in the voice map, set unrestricted to true
    await initVoiceMap(true);

    const baseName = args?.voice || name2;
    const name = (baseName === 'SillyTavern System' ? DEFAULT_VOICE_MARKER : baseName) || DEFAULT_VOICE_MARKER;

    const voiceMapEntry = resolveSpeakerVoiceMapEntry(name);

    if (voiceMapEntry === DISABLED_VOICE_MARKER) {
        toastr.info(t`TTS voice for ${name} is disabled.`)?.find?.('.toast-message').attr('data-i18n-ignore', '');
        await initVoiceMap(false);
        return;
    }

    if (!voiceMapEntry) {
        toastr.info(t`Specified voice for ${name} was not found. Check the TTS extension settings.`)?.find?.('.toast-message').attr('data-i18n-ignore', '');
        await initVoiceMap(false);
        return;
    }

    resetTtsPlayback();
    processAndQueueTtsMessage({ mes: text, name: name }, null, { manual: true });
    await moduleWorker();

    // Return back to the chat voices
    await initVoiceMap(false);
    return '';
}

async function ensureTtsInitialized() {
    if (!ttsShellInitializationPromise && !window._ttsExtensionInitialized) {
        init();
    }
    if (ttsShellInitializationPromise) {
        await ttsShellInitializationPromise;
    }
    // Provider readiness stays retryable: a failed load never poisons the shell.
    await ensureTtsProviderLoaded();
}

function resolveSpeakerVoiceMapEntry(key) {
    const direct = voiceMap[key] === DEFAULT_VOICE_MARKER ? voiceMap[DEFAULT_VOICE_MARKER] : voiceMap[key];
    if (direct !== undefined || !extension_settings.tts.multi_voice_enabled || key === DEFAULT_VOICE_MARKER) {
        return direct;
    }
    // Multi-voice maps only store expanded keys; plain-name callers (e.g. /speak)
    // resolve through the speaker's "(Other text)" entry.
    const expandedKey = `${key} (Other text)`;
    return voiceMap[expandedKey] === DEFAULT_VOICE_MARKER ? voiceMap[DEFAULT_VOICE_MARKER] : voiceMap[expandedKey];
}

function hasVoiceMapForSpeaker(name) {
    const keys = extension_settings.tts.multi_voice_enabled && name !== DEFAULT_VOICE_MARKER
        ? [`${name} ("Quotes")`, `${name} (*Text inside asterisks*)`, `${name} (Other text)`]
        : [name];
    return keys.every(key => {
        const mapped = resolveSpeakerVoiceMapEntry(key);
        return mapped === DISABLED_VOICE_MARKER || Boolean(mapped);
    });
}

export async function narrateTtsMessage(message, { messageId = null, manual = false, force = false, isStillVisible = null, propagateErrors = false, unrestrictedVoiceMap = false, token = null } = {}) {
    const epoch = ttsPlaybackEpoch;
    if (!message || typeof message !== 'object') {
        return false;
    }

    const isManual = Boolean(manual || force);
    const ownedToken = !isManual && !token ? beginPlayback() : null;
    token ||= ownedToken;
    const current = () => token ? token.isCurrent() : isTtsEpochCurrent(epoch);
    try {
        try {
            if (!ttsShellInitializationPromise && !window._ttsExtensionInitialized) init();
            if (ttsShellInitializationPromise) await ttsShellInitializationPromise;
        } catch (error) {
            console.warn('TTS initialization failed', error);
            if (propagateErrors) throw error;
            return false;
        }

        if (!extension_settings.tts.enabled) {
            if (isManual) toastr.warning('TTS is disabled. Please enable it in the extension settings.');
            return false;
        }
        if (!isManual && (!current() || !extension_settings.tts.auto_generation || (message.is_user && !extension_settings.tts.narrate_user))) return false;
        if (!String(message.mes || '').trim() && !message.extra?.display_text) {
            if (isManual) toastr.info('No text to narrate.');
            return false;
        }

        const speaker = String(message.name || DEFAULT_VOICE_MARKER).trim() || DEFAULT_VOICE_MARKER;
        try {
            // Retry readiness per request; earlier failures never permanently reject narration.
            await ensureTtsProviderLoaded();
            await initVoiceMap(Boolean(unrestrictedVoiceMap), [speaker]);
            if (!hasVoiceMapForSpeaker(speaker)) {
                if (isManual) toastr.info(t`Specified voice for ${speaker} was not found. Check the TTS extension settings.`)?.find?.('.toast-message').attr('data-i18n-ignore', '');
                return false;
            }
        } catch (error) {
            console.warn('TTS voice map initialization failed', error);
            if (isManual) toastr.warning('Could not load the voice list. Check the text to speech settings, then try again.');
            if (propagateErrors) throw error;
            return false;
        }

        // Revalidate after readiness and voice-map waits.
        if (!isManual && (!current() || !extension_settings.tts.enabled || !extension_settings.tts.auto_generation
            || (typeof isStillVisible === 'function' && !isStillVisible()))) return false;
        if (isManual) resetTtsPlayback();
        processAndQueueTtsMessage({ ...message, name: speaker }, messageId, { manual: isManual, isStillVisible });
        await wrapper.update();
        return isManual || current();
    } finally {
        ownedToken?.end();
    }
}

async function moduleWorker() {
    if (!extension_settings.tts.enabled) {
        return;
    }

    await processTtsQueue();
    await processAudioJobQueue();
    updateUiAudioPlayState();
}

function resetTtsPlayback() {
    // Every started chunk/job belongs to an epoch; bumping it makes any
    // in-flight async work from the previous playback state a no-op.
    ttsPlaybackEpoch += 1;

    // Abort in-flight provider generation where signals are supported.
    ttsGenerationAbortController?.abort();
    ttsGenerationAbortController = null;
    for (const controller of preparedDownloads) controller.abort();
    preparedDownloads.clear();

    // Stop system TTS utterance
    cancelTtsPlay();

    // Clear currently processing jobs
    currentTtsJob = null;
    currentAudioJob = null;

    // Reset audio element
    audioElement.currentTime = 0;
    audioElement.src = '';

    // Clear any queue items
    ttsJobQueue.splice(0, ttsJobQueue.length);
    audioJobQueue.splice(0, audioJobQueue.length);

    // Set audio ready to process again
    audioQueueProcessorReady = true;
    resetNarrateButtonIcon();
}

function resetNarrateButtonIcon() {
    if (activeNarrateButton) {
        activeNarrateButton.removeClass('fa-stop').addClass('fa-bullhorn');
        activeNarrateButton = null;
    }
}

function isTtsProcessing() {
    let processing = false;

    // Check job queues
    if (ttsJobQueue.length > 0 || audioJobQueue.length > 0 || preparedDownloads.size > 0) {
        processing = true;
    }
    // Check current jobs
    if (currentTtsJob != null || currentAudioJob != null) {
        processing = true;
    }
    return processing;
}

/**
 * @typedef {ChatMessage & { id?: number, manual?: boolean, segmentText?: string, segmentType?: string, ttsBatch?: TtsBatch }} TtsMessage
 */

/**
 * The parts of one narration request: a message's paragraphs and voice segments, or a whole read conversation.
 * @typedef {{ shownErrors: string[] }} TtsBatch
 */

/**
 * Clones a message, attaches the given message ID, then splits by paragraphs
 * (if enabled) and adds each part to the TTS job queue.
 * @param {ChatMessage} message - The message object to be processed.
 * @param {number|null} [messageId=null] - The chat message index to associate with TTS events.
 * @param {object} [options={}] - Additional options for processing.
 * @param {boolean} [options.manual=false] - Whether this TTS job was manually triggered (e.g., from the UI) rather than automatically from a new chat message.
 * @param {TtsBatch|null} [options.batch=null] - The narration request this message belongs to; a new one by default.
 * @returns {void}
 */
function processAndQueueTtsMessage(message, messageId = null, { manual = false, isStillVisible = null, batch = null } = {}) {
    /** @type {TtsMessage} */
    const clone = safeClone(message);
    clone.id = messageId ?? null;
    clone.manual = manual ?? false;
    clone.isStillVisible = isStillVisible;
    clone.ttsBatch = batch ?? createTtsBatch();

    if (!extension_settings.tts.narrate_by_paragraphs) {
        ttsJobQueue.push(clone);
        return;
    }

    const lines = clone.mes.split('\n');

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (line.length === 0) {
            continue;
        }

        ttsJobQueue.push(
            Object.assign({}, clone, {
                mes: line,
            }),
        );
    }
}

function debugTtsPlayback() {
    console.log(JSON.stringify(
        {
            'ttsProviderName': ttsProviderName,
            'voiceMap': voiceMap,
            'audioPaused': audioPaused,
            'audioJobQueue': audioJobQueue,
            'currentAudioJob': currentAudioJob,
            'audioQueueProcessorReady': audioQueueProcessorReady,
            'ttsJobQueue': ttsJobQueue,
            'currentTtsJob': currentTtsJob,
            'ttsConfig': extension_settings.tts,
        },
    ));
}
globalThis.debugTtsPlayback = debugTtsPlayback;

//##################//
//   Audio Control  //
//##################//

let audioElement = new Audio();
audioElement.id = 'tts_audio';
audioElement.autoplay = false;

/**
 * @type AudioJob[] Audio job queue
 * @typedef {{audioBlob: Blob | string, char: string}} AudioJob Audio job object
 */
const audioJobQueue = [];
const preparedDownloads = new Set();

/** Register the whole automatic presentation, including claim/provider readiness waits. */
function beginPlayback() {
    if (!extension_settings.tts?.enabled || !extension_settings.tts.auto_generation) return null;
    const epoch = ttsPlaybackEpoch;
    const controller = new AbortController();
    preparedDownloads.add(controller);
    return { epoch, signal: controller.signal,
        isCurrent: () => isTtsEpochCurrent(epoch) && !controller.signal.aborted,
        end: () => preparedDownloads.delete(controller) };
}
/**
 * @type AudioJob Current audio job
 */
let currentAudioJob;
let audioPaused = false;
let audioQueueProcessorReady = true;

/**
 * Play audio data from audio job object.
 * @param {AudioJob} audioJob Audio job object
 * @returns {Promise<void>} Promise that resolves when audio playback is started
 */
async function playAudioData(audioJob) {
    const { audioBlob, char } = audioJob;
    const isCurrent = () => currentAudioJob === audioJob && audioJob.isCurrent?.() !== false;
    const discard = () => { if (currentAudioJob === audioJob) completeCurrentAudioJob(audioJob); };
    if (currentAudioJob !== audioJob) {
        console.log('Cancelled TTS playback because currentAudioJob was null');
        return;
    }
    if (audioBlob instanceof Blob) {
        const srcUrl = await getBase64Async(audioBlob);
        if (!isCurrent()) { discard(); return; }

        // VRM lip sync
        if (extension_settings.vrm?.enabled && typeof globalThis.vrmLipSync === 'function') {
            await globalThis.vrmLipSync(audioBlob, char);
            if (!isCurrent()) { discard(); return; }
        }

        audioElement.src = srcUrl;
    } else if (typeof audioBlob === 'string') {
        if (!isCurrent()) { discard(); return; }
        audioElement.src = audioBlob;
    } else {
        throw `TTS received invalid audio data type ${typeof audioBlob}`;
    }
    audioElement.addEventListener('ended', () => completeCurrentAudioJob(audioJob), { once: true });
    audioElement.addEventListener('canplay', () => {
        if (!isCurrent()) { discard(); return; }
        console.debug('Starting TTS playback');
        audioElement.playbackRate = audioJob.playbackRate ?? extension_settings.tts.playback_rate;
        void audioElement.play();
    }, { once: true });
}

globalThis.tts_preview = function (id) {
    const audio = document.getElementById(id);

    if (audio instanceof HTMLAudioElement && !$(audio).data('disabled')) {
        audio.play();
    } else {
        ttsProvider.previewTtsVoice(id);
    }
};

async function onTtsVoicesClick() {
    let popupText = '';

    try {
        await ensureTtsProviderLoaded();
        const voiceIds = await ttsProvider.fetchTtsVoiceObjects();

        for (const voice of voiceIds) {
            popupText += `
            <div class="voice_preview">
                <span class="voice_lang">${voice.lang || ''}</span>
                <b class="voice_name"${voice.translatable ? '' : ' data-i18n-ignore'}>${voice.name}</b>
                <i onclick="tts_preview('${voice.voice_id}')" class="fa-solid fa-play"></i>
            </div>`;
            if (voice.preview_url) {
                popupText += `<audio id="${voice.voice_id}" src="${voice.preview_url}" data-disabled="${voice.preview_url == false}"></audio>`;
            }
        }
    } catch {
        popupText = 'Could not load voices list. Check your API key.';
    }

    callGenericPopup(popupText, POPUP_TYPE.TEXT, '', { allowVerticalScrolling: true });
}

function updateUiAudioPlayState() {
    if (extension_settings.tts.enabled == true) {
        $('#ttsExtensionMenuItem').show();
        let img;
        // Give user feedback that TTS is active by setting the stop icon if processing or playing
        if (!audioElement.paused || isTtsProcessing()) {
            img = 'fa-solid fa-stop-circle extensionsMenuExtensionButton';
        } else {
            img = 'fa-solid fa-circle-play extensionsMenuExtensionButton';
        }
        const control = $('#tts_media_control');
        if (control.attr('class') !== img) control.attr('class', img);
    } else {
        $('#ttsExtensionMenuItem').hide();
    }
}

function onAudioControlClicked() {
    audioElement.src = '/sounds/silence.mp3';
    let context = getContext();
    // Not pausing, doing a full stop to anything TTS is doing. Better UX as pause is not as useful
    if (!audioElement.paused || isTtsProcessing()) {
        resetTtsPlayback();
    } else if (context?.chat?.length > 0) {
        // Default play behavior if not processing or playing is to play the last message.
        const id = context.chat.length - 1;
        processAndQueueTtsMessage(context.chat[id], id, { manual: true });
    }
    updateUiAudioPlayState();
}

function addAudioControl() {
    $('#tts_wand_container').append(applyLocale(`
        <div id="ttsExtensionMenuItem" class="list-group-item flex-container flexGap5">
            <div id="tts_media_control" class="extensionsMenuExtensionButton "/></div>
            <span data-i18n="TTS Playback">TTS Playback</span>
        </div>`));
    $('#tts_wand_container').append(applyLocale(`
        <div id="ttsExtensionNarrateAll" class="list-group-item flex-container flexGap5">
            <div class="extensionsMenuExtensionButton fa-solid fa-radio"></div>
            <span data-i18n="Narrate All Chat">Narrate All Chat</span>
        </div>`));
    $('#ttsExtensionMenuItem').attr('title', t`TTS play/pause`).attr('data-i18n', '[title]TTS play/pause').on('click', onAudioControlClicked);
    $('#ttsExtensionNarrateAll').attr('title', t`Narrate all messages in the current chat. Includes user messages, excludes hidden comments.`).attr('data-i18n', '[title]Narrate all messages in the current chat. Includes user messages, excludes hidden comments.').on('click', playFullConversation);
    updateUiAudioPlayState();
}

function completeCurrentAudioJob(audioJob = currentAudioJob) {
    if (currentAudioJob !== audioJob) return;
    audioQueueProcessorReady = true;
    currentAudioJob = null;
    if (!isTtsProcessing()) {
        resetNarrateButtonIcon();
    }
    // updateUiPlayState();
    void processAudioJobQueue();
    void wrapper.update();
}

/**
 * Accepts an HTTP response containing audio/mpeg data, and puts the data as a Blob() on the queue for playback
 * @param {Response} response
 * @param {string} char
 * @returns {Promise<{audioBlob: Blob|string, mimeType: string}>}
 */
async function addAudioJob(response, char, epoch = ttsPlaybackEpoch, isCurrent = null, playbackRate = null) {
    let audioBlob, mimeType;
    if (typeof response === 'string') {
        audioBlob = response;
        mimeType = '';
    } else {
        audioBlob = await response.blob();
        if (!audioBlob.type.startsWith('audio/')) {
            throw `TTS received HTTP response with invalid data format. Expecting audio/*, got ${audioBlob.type}`;
        }
        mimeType = audioBlob.type;
    }
    // Late chunks from a cancelled/reset job must never resume playback.
    if (!isTtsEpochCurrent(epoch) || isCurrent?.() === false) {
        return null;
    }
    audioJobQueue.push({ audioBlob, char, epoch, isCurrent, playbackRate });
    console.debug('Pushed audio job to queue.');
    await processAudioJobQueue();
    return { audioBlob, mimeType };
}

/**
 * Play audio the server already prepared for a native completion. The audio is
 * fetched as a Blob so VRM lip sync keeps working, exactly like extension TTS.
 * @param {string} url Server audio URL
 * @param {{speaker?: string, isStillVisible?: () => boolean, token?: object, playbackRate?: number}} [options]
 * @returns {Promise<boolean>}
 */
async function playPreparedAudio(url, { speaker = '', isStillVisible = null, token = null, playbackRate = null } = {}) {
    if (playbackRate !== null && (!Number.isFinite(playbackRate) || playbackRate <= 0 || playbackRate > 16)) return false;
    const epoch = token?.epoch ?? ttsPlaybackEpoch;
    const controller = new AbortController();
    const abort = () => controller.abort();
    token?.signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 30000);
    const current = () => isTtsEpochCurrent(epoch) && token?.isCurrent() !== false && !controller.signal.aborted
        && extension_settings.tts?.enabled === true && extension_settings.tts.auto_generation === true
        && (typeof isStillVisible !== 'function' || isStillVisible());
    preparedDownloads.add(controller);
    try {
        if (!ttsShellInitializationPromise && !window._ttsExtensionInitialized) {
            init();
        }
        if (ttsShellInitializationPromise) {
            await ttsShellInitializationPromise;
        }
        if (!current()) return false;
        const response = await fetch(url, { credentials: 'same-origin', signal: controller.signal });
        if (!response.ok || !current()) return false;
        const char = String(speaker || DEFAULT_VOICE_MARKER).trim() || DEFAULT_VOICE_MARKER;
        const result = await addAudioJob(response, char, epoch, current, playbackRate);
        return result !== null && current();
    } catch (error) {
        if (error?.name !== 'AbortError') console.warn('Prepared TTS playback failed', error);
        return false;
    } finally {
        clearTimeout(timeout);
        token?.signal.removeEventListener('abort', abort);
        preparedDownloads.delete(controller);
    }
}

async function processAudioJobQueue() {
    // Nothing to do, audio not completed, or audio paused - stop processing.
    if (audioJobQueue.length == 0 || !audioQueueProcessorReady || audioPaused) {
        return audioQueuePumpPromise;
    }
    if (audioQueuePumpPromise) return audioQueuePumpPromise;

    const audioJob = audioJobQueue.shift();
    if ((audioJob?.epoch != null && !isTtsEpochCurrent(audioJob.epoch)) || audioJob?.isCurrent?.() === false) {
        return processAudioJobQueue();
    }
    audioQueueProcessorReady = false;
    currentAudioJob = audioJob;
    audioQueuePumpPromise = playAudioData(audioJob)
        .catch(error => {
            toastr.error(shownError(error) || translate(error?.name || 'Error'))?.find?.('.toast-message').attr('data-i18n-ignore', '');
            console.error(error);
            if (currentAudioJob === audioJob) {
                currentAudioJob = null;
                audioQueueProcessorReady = true;
            }
        })
        .finally(() => {
            audioQueuePumpPromise = null;
            if (audioQueueProcessorReady && audioJobQueue.length > 0) {
                void processAudioJobQueue();
            }
        });
    return audioQueuePumpPromise;
}

//################//
//  TTS Control   //
//################//

/** @type {TtsMessage[]} */
const ttsJobQueue = [];
/** @type {TtsMessage|null} */
let currentTtsJob = null; // Null if nothing is currently being processed

function scheduleTtsQueueWakeup() {
    // SimpleMutex releases isBusy inside a `finally`; a microtask can run before
    // that release and get swallowed. A macrotask is guaranteed to observe it.
    setTimeout(() => void wrapper.update(), 0);
}

function completeTtsJob() {
    console.info(`Current TTS job for ${currentTtsJob?.name} completed.`);
    currentTtsJob = null;
    if (ttsJobQueue.length > 0) {
        scheduleTtsQueueWakeup();
    }
}

function isTtsEpochCurrent(epoch) {
    return epoch === ttsPlaybackEpoch;
}

async function pumpAsyncTtsResponses(response, processResponse, isCurrent = () => true) {
    if (typeof response?.[Symbol.asyncIterator] === 'function') {
        try {
            for await (const chunk of response) {
                if (!isCurrent()) return false;
                await processResponse(chunk);
            }
        } finally {
            if (!isCurrent()) await response.return?.().catch(() => {});
        }
        return isCurrent();
    }
    if (!isCurrent()) return false;
    await processResponse(response);
    return isCurrent();
}

async function tts(text, voiceId, char, voiceMapKey = null) {
    const job = currentTtsJob;
    const messageId = currentTtsJob?.id ?? null;
    const jobEpoch = ttsPlaybackEpoch;
    const isCurrent = () => isTtsEpochCurrent(jobEpoch) && (job?.manual || !job?.isStillVisible ||
        (extension_settings.tts.enabled && extension_settings.tts.auto_generation && job.isStillVisible()));
    const controller = new AbortController();
    ttsGenerationAbortController = controller;
    let terminalStatus = 'error';

    await eventSource.emit(event_types.TTS_JOB_STARTED, { messageId, characterName: char, text, voiceId });

    async function processResponse(response) {
        // RVC injection
        if (typeof globalThis.rvcVoiceConversion === 'function' && extension_settings.rvc.enabled)
            response = await globalThis.rvcVoiceConversion(response, char, text);

        if (!isCurrent()) return;
        const audioResult = await addAudioJob(response, char, jobEpoch, isCurrent);
        if (!audioResult) return;
        const eventData = { messageId, characterName: char, text, audio: audioResult.audioBlob, mimeType: audioResult.mimeType };
        await eventSource.emit(event_types.TTS_AUDIO_READY, eventData);
    }

    try {
        if (!isCurrent()) { terminalStatus = 'cancelled'; return; }
        // voiceMapKey can also include segment qualifiers, e.g. '{char} ("Quotes")'.
        // The abort signal is a trailing optional argument; providers without
        // cancellation support simply ignore it.
        const response = await ttsProvider.generateTts(text, voiceId, voiceMapKey, controller.signal);
        const finishedCurrent = await pumpAsyncTtsResponses(response, processResponse, isCurrent);
        terminalStatus = finishedCurrent ? 'success' : 'cancelled';
        if (finishedCurrent) completeTtsJob();
    } catch (error) {
        terminalStatus = controller.signal.aborted || !isCurrent() || error?.name === 'AbortError' ? 'cancelled' : 'error';
        if (terminalStatus === 'error') throw error;
    } finally {
        if (currentTtsJob === job && terminalStatus === 'cancelled') completeTtsJob();
        if (ttsGenerationAbortController === controller) ttsGenerationAbortController = null;
        // Every started job ends with exactly one terminal event.
        await eventSource.emit(event_types.TTS_JOB_COMPLETE, { messageId, characterName: char, status: terminalStatus });
    }
}

/**
 * The narration queue's failure toast: the error's own message, without the 'Error: ' prefix, so a known message can
 * be translated. In 'HTTP <status>: <body>' the status stays as written and only a body the dictionary knows is
 * translated; any other provider wording is shown as written. Thrown strings are shown as before.
 * @param {unknown} error
 * @returns {string}
 */
function getTtsQueueErrorMessage(error) {
    if (!(error instanceof Error)) return String(error);
    const http = /^HTTP (\d+): ([\s\S]+)$/.exec(error.message);
    if (http) return `HTTP ${http[1]}: ${localizeMessage(http[2])}`;
    return error.message || String(error);
}

/** @returns {TtsBatch} */
function createTtsBatch() {
    return { shownErrors: [] };
}

/**
 * Whether narration failed because the voice provider could not be reached, rather than over a setting or the text.
 * @param {unknown} error
 * @returns {boolean}
 */
function isTtsConnectionError(error) {
    const { name, message: ownMessage } = /** @type {{ name?: unknown, message?: unknown }} */ (Object(error ?? {}));
    if (name === 'NetworkError' || name === 'TimeoutError') return true;
    const message = typeof ownMessage === 'string' ? ownMessage : String(error ?? '');
    return /^HTTP (?:408|429|5\d\d)\b/.test(message)
        || /failed to fetch|load failed|network ?error|timed? ?out|connection (?:lost|refused|reset|closed)|socket hang up|econn(?:refused|reset)|unreachable|bad gateway|service unavailable|gateway time-?out/i.test(message);
}

/**
 * Neconyan: one notice per narration request. When the provider cannot be reached, the request's remaining parts are
 * dropped instead of each failing with the same toast; a repeat of a notice already shown is only logged.
 * @param {TtsMessage|null} job
 * @param {unknown} error
 * @returns {boolean} Whether to show the error.
 */
function settleTtsQueueFailure(job, error) {
    const batch = job?.ttsBatch;
    if (!batch) return true;
    if (isTtsConnectionError(error)) {
        for (let i = ttsJobQueue.length - 1; i >= 0; i--) {
            if (ttsJobQueue[i].ttsBatch === batch) ttsJobQueue.splice(i, 1);
        }
    }
    const message = getTtsQueueErrorMessage(error);
    if (batch.shownErrors.includes(message)) {
        console.warn('Text to speech failed again:', error);
        return false;
    }
    batch.shownErrors.push(message);
    return true;
}

async function processTtsQueue() {
    // Called each moduleWorker iteration to pull chat messages from queue
    if (currentTtsJob || ttsJobQueue.length <= 0 || audioPaused) {
        return;
    }

    console.debug('New message found, running TTS');
    currentTtsJob = ttsJobQueue.shift();

    // Handle segmented jobs that already have processed text
    if (currentTtsJob.segmentType && currentTtsJob.segmentText) {
        const char = currentTtsJob.name;
        const segmentText = currentTtsJob.segmentText;
        const segmentType = currentTtsJob.segmentType;

        console.log(`TTS (${segmentType}): ${segmentText}`);

        try {
            let voiceMapKey = char;

            // If multi-voice is enabled, modify the voice map key based on segment type
            if (extension_settings.tts.multi_voice_enabled && char !== DEFAULT_VOICE_MARKER) {
                switch (segmentType) {
                    case 'dialogue':
                        voiceMapKey = `${char} ("Quotes")`;
                        break;
                    case 'action':
                        voiceMapKey = `${char} (*Text inside asterisks*)`;
                        break;
                    case 'other':
                    default:
                        voiceMapKey = `${char} (Other text)`;
                        break;
                }
            }

            const voiceMapEntry = voiceMap[voiceMapKey] === DEFAULT_VOICE_MARKER ? voiceMap[DEFAULT_VOICE_MARKER] : voiceMap[voiceMapKey];

            if (voiceMapEntry === DISABLED_VOICE_MARKER) {
                const storageKey = `tts_disabled_warned_${char}`;
                if (!accountStorage.getItem(storageKey) || currentTtsJob.manual) {
                    accountStorage.setItem(storageKey, 'true');
                    toastr.info(t`TTS voice for ${char} is disabled.`)?.find?.('.toast-message').attr('data-i18n-ignore', '');
                }
                currentTtsJob = null;
                scheduleTtsQueueWakeup();
                return;
            }

            if (!voiceMapEntry) {
                throw formatLocaleSlots(uiText('${0} not in voicemap. Configure character in extension settings voice map'), char);
            }

            const voice = await ttsProvider.getVoice(voiceMapEntry);
            const voiceId = voice?.voice_id;
            if (voiceId == null) {
                const message = t`The voice chosen for ${char} could not be found. Check the text to speech settings.`;
                if (settleTtsQueueFailure(currentTtsJob, message)) {
                    toastr.error(message)?.find?.('.toast-message').attr('data-i18n-ignore', '');
                }
                console.error(`Unable to attain voiceId for ${char}`);
                currentTtsJob = null;
                scheduleTtsQueueWakeup();
                return;
            }

            // Pass the full voiceMapKey (e.g., "User ("Quotes")") as well with character name
            await tts(segmentText, voiceId, char, voiceMapKey);
        } catch (error) {
            if (settleTtsQueueFailure(currentTtsJob, error)) toastr.error(getTtsQueueErrorMessage(error));
            console.error(error);
            currentTtsJob = null;
            scheduleTtsQueueWakeup();
        }
        return;
    }

    // Process unsegmented job (first time processing)
    let text = extension_settings.tts.narrate_translated_only ? (currentTtsJob?.extra?.display_text || currentTtsJob.mes) : currentTtsJob.mes;

    // Substitute macros
    text = substituteParams(text);

    if (extension_settings.tts.skip_codeblocks) {
        text = text.replace(/```.*?```/gs, '').trim();
        text = text.replace(/~~~.*?~~~/gs, '').trim();
    }

    text = filterTtsAsterisks(text, {
        narrateDialoguesOnly: extension_settings.tts.narrate_dialogues_only,
        passAsterisks: extension_settings.tts.pass_asterisks,
    });

    // Neconyan: Strip tag markup before quote extraction so wrappers preserve dialogue without narrating attributes.
    if (extension_settings.tts.narrate_quoted_only) {
        const partJoiner = (ttsProvider?.separator || ' ... ');
        if (extension_settings.tts.skip_tags) {
            text = stripTtsTaggedBlocks(text, { preserveFormatting: true });
        }
        text = text.replace(/<.*?>/g, '').trim();
        text = joinQuotedBlocks(text, { separator: partJoiner, includeQuotes: true });
    }

    if (extension_settings.tts.skip_tags) {
        text = text.replace(/<.*?>[\s\S]*?<\/.*?>/g, '').trim();
    }

    if (extension_settings.tts.apply_regex && extension_settings.tts.regex_pattern) {
        const regex = regexFromString(extension_settings.tts.regex_pattern);
        if (regex) {
            // Clean up extra spaces that might be left after removal
            text = text.replace(regex, '').replace(/\s+/g, ' ').trim();
        } else {
            console.warn('Invalid regex pattern:', extension_settings.tts.regex_pattern);
        }
    }

    // Remove embedded images
    text = text.replace(/!\[.*?]\([^)]*\)/g, '');

    if (typeof ttsProvider?.processText === 'function') {
        text = await ttsProvider.processText(text);
    }

    // Collapse newlines and spaces into single space
    text = text.replace(/\s+/g, ' ').trim();

    console.log(`TTS: ${text}`);
    const char = currentTtsJob.name;

    // Remove character name from start of the line if power user setting is disabled
    if (char && !power_user.allow_name2_display) {
        const escapedChar = escapeRegex(char);
        text = text.replace(new RegExp(`^${escapedChar}:`, 'gm'), '');
    }

    try {
        if (!text) {
            console.warn('Got empty text in TTS queue job.');
            completeTtsJob();
            return;
        }

        // Parse message into segments if multi-voice is enabled
        const segments = parseMessageSegments(text, extension_settings.tts.multi_voice_enabled);

        if (segments.length === 0) {
            console.warn('No valid segments found in text.');
            completeTtsJob();
            return;
        }

        // Add all segments to the queue as separate jobs (in reverse order so they process in correct order)
        const ttsBatch = currentTtsJob.ttsBatch ?? createTtsBatch();
        for (let i = segments.length - 1; i >= 0; i--) {
            const segmentJob = {
                name: char,
                segmentType: segments[i].type,
                segmentText: segments[i].text,
                is_user: currentTtsJob.is_user,
                mes: currentTtsJob.mes,
                extra: currentTtsJob.extra,
                id: currentTtsJob.id,
                manual: currentTtsJob.manual,
                isStillVisible: currentTtsJob.isStillVisible,
                ttsBatch,
            };
            ttsJobQueue.unshift(segmentJob);
        }

        // Clear current job so the segmented jobs can be processed
        currentTtsJob = null;
        scheduleTtsQueueWakeup();
    } catch (error) {
        if (settleTtsQueueFailure(currentTtsJob, error)) toastr.error(getTtsQueueErrorMessage(error));
        console.error(error);
        currentTtsJob = null;
        scheduleTtsQueueWakeup();
    }
}

async function playFullConversation() {
    resetTtsPlayback();

    if (!extension_settings.tts.enabled) {
        return toastr.warning('TTS is disabled. Please enable it in the extension settings.');
    }

    const context = getContext();
    const batch = createTtsBatch();

    context.chat.forEach((msg, i) => {
        if (!msg.is_system && msg.mes !== '...' && msg.mes !== '') {
            processAndQueueTtsMessage(msg, i, { manual: false, batch });
        }
    });

    if (ttsJobQueue.length === 0) {
        return toastr.info('No messages to narrate.');
    }
}

globalThis.playFullConversation = playFullConversation;

//#############################//
//  Extension UI and Settings  //
//#############################//

function loadSettings() {
    if (Object.keys(extension_settings.tts).length === 0) {
        Object.assign(extension_settings.tts, defaultSettings);
    }
    for (const key in defaultSettings) {
        if (!(key in extension_settings.tts)) {
            extension_settings.tts[key] = defaultSettings[key];
        }
    }
    if (extension_settings.tts.currentProvider === 'Coqui') {
        extension_settings.tts.currentProvider = 'System';
        extension_settings.tts.enabled = false;
        saveSettingsDebounced();
    }
    $('#tts_provider').val(extension_settings.tts.currentProvider);
    $('#tts_enabled').prop(
        'checked',
        extension_settings.tts.enabled,
    );
    $('#tts_narrate_dialogues').prop('checked', extension_settings.tts.narrate_dialogues_only);
    $('#tts_narrate_quoted').prop('checked', extension_settings.tts.narrate_quoted_only);
    $('#tts_auto_generation').prop('checked', extension_settings.tts.auto_generation);
    $('#tts_periodic_auto_generation').prop('checked', extension_settings.tts.periodic_auto_generation);
    $('#tts_narrate_by_paragraphs').prop('checked', extension_settings.tts.narrate_by_paragraphs);
    $('#tts_narrate_translated_only').prop('checked', extension_settings.tts.narrate_translated_only);
    $('#tts_narrate_user').prop('checked', extension_settings.tts.narrate_user);
    $('#tts_pass_asterisks').prop('checked', extension_settings.tts.pass_asterisks);
    $('#tts_skip_codeblocks').prop('checked', extension_settings.tts.skip_codeblocks);
    $('#tts_skip_tags').prop('checked', extension_settings.tts.skip_tags);
    $('#tts_multi_voice_enabled').prop('checked', extension_settings.tts.multi_voice_enabled);
    $('#tts_apply_regex').prop('checked', extension_settings.tts.apply_regex);
    $('#tts_regex_pattern').val(extension_settings.tts.regex_pattern);
    $('#tts_regex_block').toggle(extension_settings.tts.apply_regex);
    updateRegexPatternWarning();
    $('#playback_rate').val(extension_settings.tts.playback_rate);
    $('#playback_rate_counter').val(Number(extension_settings.tts.playback_rate).toFixed(2));
    $('#playback_rate_block').toggle(extension_settings.tts.currentProvider !== 'System');

    $('body').toggleClass('tts', extension_settings.tts.enabled);
}

const defaultSettings = {
    voiceMap: '',
    ttsEnabled: false,
    currentProvider: 'ElevenLabs',
    auto_generation: true,
    narrate_user: false,
    playback_rate: 1,
    multi_voice_enabled: false,
    apply_regex: false,
    regex_pattern: '',
};

function setTtsStatus(status, success) {
    $('#tts_status').text(status);
    if (success) {
        $('#tts_status').removeAttr('style');
    } else {
        $('#tts_status').css('color', 'red');
    }
}

function onRefreshClick() {
    ensureTtsProviderLoaded().then(() => Promise.all([
        ttsProvider.onRefreshClick(),
        // updateVoiceMap()
    ])).then(() => {
        extension_settings.tts[ttsProviderName] = ttsProvider.settings;
        saveSettingsDebounced();
        setTtsStatus('Successfully applied settings', true);
        console.info(`Saved settings ${ttsProviderName} ${JSON.stringify(ttsProvider.settings)}`);
        initVoiceMap();
        updateVoiceMap();
    }).catch(error => {
        toastr.error(shownError(error) || translate(error?.name || 'Error'))?.find?.('.toast-message').attr('data-i18n-ignore', '');
        console.error(error);
        setTtsStatus(shownError(error) || translate(error?.name || 'Error'), false);
    });
}

function onEnableClick() {
    extension_settings.tts.enabled = $('#tts_enabled').is(
        ':checked',
    );
    updateUiAudioPlayState();
    syncTtsWorker();
    saveSettingsDebounced();
    $('body').toggleClass('tts', extension_settings.tts.enabled);
    if (extension_settings.tts.enabled) {
        void ensureTtsProviderLoaded().catch(error => {
            console.warn('TTS provider initialization failed; it will be retried on demand.', error);
        });
    }
}


function onAutoGenerationClick() {
    extension_settings.tts.auto_generation = !!$('#tts_auto_generation').prop('checked');
    saveSettingsDebounced();
}


function onPeriodicAutoGenerationClick() {
    extension_settings.tts.periodic_auto_generation = !!$('#tts_periodic_auto_generation').prop('checked');
    saveSettingsDebounced();
}

function onNarrateByParagraphsClick() {
    extension_settings.tts.narrate_by_paragraphs = !!$('#tts_narrate_by_paragraphs').prop('checked');
    saveSettingsDebounced();
}


function onNarrateDialoguesClick() {
    extension_settings.tts.narrate_dialogues_only = !!$('#tts_narrate_dialogues').prop('checked');
    saveSettingsDebounced();
}

function onNarrateUserClick() {
    extension_settings.tts.narrate_user = !!$('#tts_narrate_user').prop('checked');
    saveSettingsDebounced();
}

function onNarrateQuotedClick() {
    extension_settings.tts.narrate_quoted_only = !!$('#tts_narrate_quoted').prop('checked');
    saveSettingsDebounced();
}


function onNarrateTranslatedOnlyClick() {
    extension_settings.tts.narrate_translated_only = !!$('#tts_narrate_translated_only').prop('checked');
    saveSettingsDebounced();
}

function onSkipCodeblocksClick() {
    extension_settings.tts.skip_codeblocks = !!$('#tts_skip_codeblocks').prop('checked');
    saveSettingsDebounced();
}

function onSkipTagsClick() {
    extension_settings.tts.skip_tags = !!$('#tts_skip_tags').prop('checked');
    saveSettingsDebounced();
}

function onPassAsterisksClick() {
    extension_settings.tts.pass_asterisks = !!$('#tts_pass_asterisks').prop('checked');
    saveSettingsDebounced();
    console.log('setting pass asterisks', extension_settings.tts.pass_asterisks);
}

function onMultiVoiceClick() {
    extension_settings.tts.multi_voice_enabled = !!$('#tts_multi_voice_enabled').prop('checked');
    saveSettingsDebounced();
    // Reinitialize voice map to show/hide voices
    initVoiceMap();
}

function onApplyRegexChange() {
    extension_settings.tts.apply_regex = !!$('#tts_apply_regex').prop('checked');
    saveSettingsDebounced();
    $('#tts_regex_block').toggle(extension_settings.tts.apply_regex);
    updateRegexPatternWarning();
}

function onRegexPatternChange() {
    extension_settings.tts.regex_pattern = $('#tts_regex_pattern').val().toString();
    saveSettingsDebounced();
    updateRegexPatternWarning();
}

function updateRegexPatternWarning() {
    const warning = $('#tts_regex_warning');
    if (!extension_settings.tts.apply_regex) {
        warning.hide();
        return;
    }

    const pattern = extension_settings.tts.regex_pattern;
    if (!pattern) {
        warning.hide();
        return;
    }

    const regex = regexFromString(pattern);
    warning.toggle(!regex);
}

//##############//
// TTS Provider //
//##############//

async function loadTtsProviderInternal(provider) {
    if (!provider) {
        throw new Error(uiText('No TTS provider is selected.'));
    }

    const providerEntry = ttsProviders[provider];
    if (typeof providerEntry !== 'function') {
        throw new Error(formatLocaleSlots(uiText('TTS provider ${0} is unavailable.'), provider));
    }

    const Provider = lazyTtsProviderLoaders.has(providerEntry) ? await providerEntry() : providerEntry;
    if (typeof Provider !== 'function') {
        throw new Error(formatLocaleSlots(uiText('TTS provider ${0} is unavailable.'), provider));
    }

    // Clear the current config and add new config only once the provider code is ready.
    $('#tts_provider_settings').html('');
    const nextProvider = new Provider();

    // Init provider settings
    $('#tts_provider_settings').append(nextProvider.settingsHtml);
    if (!(provider in extension_settings.tts)) {
        console.warn(`Provider ${provider} not in Extension Settings, initiatilizing provider in settings`);
        extension_settings.tts[provider] = {};
    }
    await nextProvider.loadSettings(extension_settings.tts[provider]);

    const previousProvider = ttsProvider;
    ttsProviderName = provider;
    ttsProvider = nextProvider;
    await initVoiceMap();
    if (previousProvider !== nextProvider && typeof previousProvider?.dispose === 'function') {
        previousProvider.dispose();
    }
    return nextProvider;
}

const queueTtsProviderLoad = createTtsProviderLoadQueue(loadTtsProviderInternal);

function loadTtsProvider(provider) {
    return queueTtsProviderLoad(String(provider || '').trim());
}

async function ensureTtsProviderLoaded() {
    const providerName = String(extension_settings.tts.currentProvider || $('#tts_provider').val() || defaultSettings.currentProvider || '').trim();
    if (!providerName) {
        throw new Error(uiText('No TTS provider is selected.'));
    }
    if (!ttsProvider || ttsProviderName !== providerName) {
        await loadTtsProvider(providerName);
    }
    if (!ttsProvider || ttsProviderName !== providerName || typeof ttsProvider.checkReady !== 'function') {
        throw new Error(formatLocaleSlots(uiText('TTS provider ${0} did not initialize.'), providerName));
    }
}

function onTtsProviderChange() {
    const ttsProviderSelection = $('#tts_provider').val();
    extension_settings.tts.currentProvider = ttsProviderSelection;
    $('#playback_rate_block').toggle(extension_settings.tts.currentProvider !== 'System');
    void loadTtsProvider(ttsProviderSelection).catch(error => {
        toastr.error(shownError(error) || translate(error?.name || 'Error'))?.find?.('.toast-message').attr('data-i18n-ignore', '');
        console.error(error);
    });
}

// Ensure that TTS provider settings are saved to extension settings.
export function saveTtsProviderSettings() {
    extension_settings.tts[ttsProviderName] = ttsProvider.settings;
    updateVoiceMap();
    saveSettingsDebounced();
    console.info(`Saved settings ${ttsProviderName} ${JSON.stringify(ttsProvider.settings)}`);
}


//###################//
// voiceMap Handling //
//###################//

async function onChatChanged(_chatId, change) {
    // Neconyan: a chat that only caught up with its saved copy is still the one being read aloud.
    if (change?.sameChat === true) return;
    await onGenerationEnded();
    resetTtsPlayback();
    const voiceMapInit = initVoiceMap();
    await Promise.race([voiceMapInit, delay(debounce_timeout.relaxed)]);
    lastMessage = null;
}

async function onMessageEvent(messageId, lastCharIndex) {
    // If TTS is disabled, do nothing
    if (!extension_settings.tts.enabled) {
        return;
    }

    // Auto generation is disabled
    if (!extension_settings.tts.auto_generation) {
        return;
    }

    const context = getContext();

    // no characters or group selected
    if (!context.groupId && context.characterId === undefined) {
        return;
    }

    // Chat changed
    if (context.chatId !== lastChatId) {
        lastChatId = context.chatId;
        lastMessageHash = getStringHash(context.chat[messageId]?.mes ?? '');

        // Force to speak on the first message in the new chat
        if (context.chat.length === 1) {
            lastMessageHash = -1;
        }
    }

    // clone message object, as things go haywire if message object is altered below (it's passed by reference)
    /** @type {TtsMessage} */
    const message = safeClone(context.chat[messageId]);
    const hashNew = getStringHash(message?.mes ?? '');

    // Ignore prompt-hidden messages
    if (message.is_system) {
        return;
    }

    // if no new messages, or same message, or same message hash, do nothing
    if (hashNew === lastMessageHash) {
        return;
    }

    // if we only want to process part of the message
    if (lastCharIndex) {
        message.mes = message.mes.substring(0, lastCharIndex);
    }

    const isLastMessageInCurrent = () =>
        lastMessage &&
        typeof lastMessage === 'object' &&
        message.swipe_id === lastMessage.swipe_id &&
        message.name === lastMessage.name &&
        message.is_user === lastMessage.is_user &&
        message.mes.indexOf(lastMessage.mes) !== -1;

    // if last message within current message, message got extended. only send diff to TTS.
    if (isLastMessageInCurrent()) {
        const tmp = safeClone(message);
        message.mes = message.mes.replace(lastMessage.mes, '');
        lastMessage = tmp;
    } else {
        lastMessage = safeClone(message);
    }

    // We're currently swiping. Don't generate voice
    if (!message || message.mes === '...' || message.mes === '') {
        return;
    }

    // Don't generate if message doesn't have a display text
    if (extension_settings.tts.narrate_translated_only && !(message?.extra?.display_text)) {
        return;
    }

    // Don't generate if message is a user message and user message narration is disabled
    if (message.is_user && !extension_settings.tts.narrate_user) {
        return;
    }

    // New messages, add new chat to history
    lastMessageHash = hashNew;
    lastChatId = context.chatId;

    console.debug(`Adding message from ${message.name} for TTS processing: "${message.mes}"`);

    if (extension_settings.tts.periodic_auto_generation && isStreamingEnabled()) {
        message.id = messageId;
        ttsJobQueue.push(message);
    } else {
        processAndQueueTtsMessage(message, messageId, { manual: false });
    }
}

async function onMessageDeleted() {
    const context = getContext();

    // update internal references to new last message
    lastChatId = context.chatId;

    // compare against lastMessageHash. If it's the same, we did not delete the last chat item, so no need to reset tts queue
    const messageHash = getStringHash((context.chat.length && context.chat[context.chat.length - 1].mes) ?? '');
    if (messageHash === lastMessageHash) {
        return;
    }
    lastMessageHash = messageHash;
    lastMessage = context.chat.length ? safeClone(context.chat[context.chat.length - 1]) : null;

    // stop any tts playback since message might not exist anymore
    resetTtsPlayback();
}

async function onGenerationStarted(generationType, _args, isDryRun) {
    // If dry running or quiet mode, do nothing
    if (isDryRun || ['quiet', 'impersonate'].includes(generationType)) {
        return;
    }

    // If TTS is disabled, do nothing
    if (!extension_settings.tts.enabled) {
        return;
    }

    // Auto generation is disabled
    if (!extension_settings.tts.auto_generation) {
        return;
    }

    // Periodic auto generation is disabled
    if (!extension_settings.tts.periodic_auto_generation) {
        return;
    }

    // If the reply is not being streamed
    if (!isStreamingEnabled()) {
        return;
    }

    // start the timer
    if (!periodicMessageGenerationTimer) {
        periodicMessageGenerationTimer = setInterval(onPeriodicMessageGenerationTick, UPDATE_INTERVAL);
    }
}

async function onGenerationEnded() {
    if (periodicMessageGenerationTimer) {
        clearInterval(periodicMessageGenerationTimer);
        periodicMessageGenerationTimer = null;
    }
    lastPositionOfParagraphEnd = -1;
}

async function onPeriodicMessageGenerationTick() {
    const context = getContext();

    // no characters or group selected
    if (!context.groupId && context.characterId === undefined) {
        return;
    }

    const lastMessageId = context.chat.length - 1;

    // the last message was from the user
    if (context.chat[lastMessageId].is_user) {
        return;
    }

    const lastMessage = safeClone(context.chat[lastMessageId]);
    const lastMessageText = lastMessage?.mes ?? '';

    // look for double ending lines which should indicate the end of a paragraph
    let newLastPositionOfParagraphEnd = lastMessageText
        .indexOf('\n\n', lastPositionOfParagraphEnd + 1);
    // if not found, look for a single ending line which should indicate the end of a paragraph
    if (newLastPositionOfParagraphEnd === -1) {
        newLastPositionOfParagraphEnd = lastMessageText
            .indexOf('\n', lastPositionOfParagraphEnd + 1);
    }

    // send the message to the tts module if we found the new end of a paragraph
    if (newLastPositionOfParagraphEnd > -1) {
        onMessageEvent(lastMessageId, newLastPositionOfParagraphEnd);

        if (periodicMessageGenerationTimer) {
            lastPositionOfParagraphEnd = newLastPositionOfParagraphEnd;
        }
    }
}

function expandCharactersForMultiVoice(characters, multiVoiceEnabled) {
    if (!multiVoiceEnabled) {
        return characters;
    }

    const expandedCharacters = [];
    for (const char of characters) {
        if (char === DEFAULT_VOICE_MARKER || char === 'SillyTavern System') {
            expandedCharacters.push(char);
        } else {
            expandedCharacters.push(`${char} ("Quotes")`);
            expandedCharacters.push(`${char} (*Text inside asterisks*)`);
            expandedCharacters.push(`${char} (Other text)`);
        }
    }
    return expandedCharacters;
}

/**
 * Get characters in current chat
 * @param {boolean} unrestricted - If true, will include all characters in voiceMapEntries, even if they are not in the current chat.
 * @param {string[]} [extraSpeakers=[]] - Speaker names that must have entries even when absent from the character list.
 * @returns {string[]} - Array of character names
 */
export function getCharacters(unrestricted, extraSpeakers = []) {
    const context = getContext();
    const requestedSpeakers = (Array.isArray(extraSpeakers) ? extraSpeakers : [])
        .map(name => String(name || '').trim())
        .filter(Boolean);

    if (unrestricted) {
        // Unrestricted maps still need the persona and any explicitly requested
        // speakers (e.g. Conversation partners) so their mapping can be edited.
        const names = context.characters.map(char => getCharacterChatName(char));
        names.unshift(DEFAULT_VOICE_MARKER);
        if (context.name1) names.push(context.name1);
        names.push(...requestedSpeakers);
        return expandCharactersForMultiVoice(names.filter(onlyUnique), extension_settings.tts.multi_voice_enabled);
    }

    let characters = [];
    if (context.groupId === null) {
        // Single char chat
        characters.push(DEFAULT_VOICE_MARKER);
        characters.push(context.name1);
        characters.push(context.name2);
    } else {
        // Group chat
        characters.push(DEFAULT_VOICE_MARKER);
        characters.push(context.name1);
        const group = context.groups.find(group => context.groupId == group.id);
        for (let member of group.members) {
            const character = context.characters.find(char => char.avatar == member);
            if (character) {
                characters.push(getCharacterChatName(character));
            }
        }
    }
    characters.push(...requestedSpeakers);
    characters = characters.filter(onlyUnique);

    return expandCharactersForMultiVoice(characters, extension_settings.tts.multi_voice_enabled);
}

const MULTI_VOICE_SUFFIXES = [' ("Quotes")', ' (*Text inside asterisks*)', ' (Other text)'];

/**
 * Finds the saved voice for a voice map row. Rows use the Character name the chat shows; maps saved
 * before a card had its own Character name used the Display name, so that entry still applies.
 * @param {string} row Voice map row, possibly with a multi-voice suffix.
 * @param {Record<string, string>} savedVoiceMap Saved voice map.
 * @param {object[]} characters Loaded characters.
 * @returns {string|undefined} The saved key for this row.
 */
function findSavedVoiceMapKey(row, savedVoiceMap, characters) {
    if (Object.hasOwn(savedVoiceMap, row)) return row;
    const suffix = MULTI_VOICE_SUFFIXES.find(item => row.endsWith(item)) ?? '';
    const chatName = suffix ? row.slice(0, -suffix.length) : row;
    const displayNames = new Set(characters
        .filter(character => getCharacterChatName(character) === chatName)
        .map(character => getCharacterDisplayName(character)));
    // Cards that share a Character name but not a Display name have no single older entry.
    if (displayNames.size !== 1) return undefined;
    const legacyKey = `${[...displayNames][0]}${suffix}`;
    return legacyKey !== row && Object.hasOwn(savedVoiceMap, legacyKey) ? legacyKey : undefined;
}

export function sanitizeId(input) {
    // Remove any non-alphanumeric characters except underscore (_) and hyphen (-)
    let sanitized = encodeURIComponent(input).replace(/[^a-zA-Z0-9-_]/g, '');

    // Ensure first character is always a letter
    if (!/^[a-zA-Z]/.test(sanitized)) {
        sanitized = 'element_' + sanitized;
    }

    return sanitized;
}

function parseVoiceMap(voiceMapString) {
    let parsedVoiceMap = {};
    for (const [charName, voiceId] of voiceMapString
        .split(',')
        .map(s => s.split(':'))) {
        if (charName && voiceId) {
            parsedVoiceMap[charName.trim()] = voiceId.trim();
        }
    }
    return parsedVoiceMap;
}


/**
 * Apply voiceMap based on current voiceMapEntries
 */
function updateVoiceMap() {
    const tempVoiceMap = {};
    for (const voice of voiceMapEntries) {
        if (voice.voiceId === null) {
            continue;
        }
        tempVoiceMap[voice.name] = voice.voiceId;
    }
    voiceMap = tempVoiceMap;
    console.log(`Voicemap updated to ${JSON.stringify(voiceMap)}`);
    if (!extension_settings.tts[ttsProviderName].voiceMap) {
        extension_settings.tts[ttsProviderName].voiceMap = {};
    }
    Object.assign(extension_settings.tts[ttsProviderName].voiceMap, voiceMap);
    saveSettingsDebounced();
}

class VoiceMapEntry {
    name;
    voiceId;
    selectElement;
    constructor(name, voiceId = DEFAULT_VOICE_MARKER) {
        this.name = name;
        this.voiceId = voiceId;
        this.selectElement = null;
    }

    addUI(voiceIds) {
        let sanitizedName = sanitizeId(this.name);
        const block = document.createElement('div');
        block.className = 'tts_voicemap_block_char flex-container flexGap5';

        const label = document.createElement('span');
        label.id = `tts_voicemap_char_${sanitizedName}`;
        // The default row is the app's own. Every other row is a name, shown as written.
        if (this.name === DEFAULT_VOICE_MARKER) {
            label.textContent = translate('[Default Voice]', 'scoped.tts.default_voice');
        } else {
            label.setAttribute('data-i18n-ignore', '');
            label.textContent = this.name;
        }

        const select = document.createElement('select');
        select.id = `tts_voicemap_char_${sanitizedName}_voice`;

        const markers = this.name === DEFAULT_VOICE_MARKER
            ? [DISABLED_VOICE_MARKER]
            : [DEFAULT_VOICE_MARKER, DISABLED_VOICE_MARKER];
        for (const marker of markers) {
            const markerLabel = marker === DEFAULT_VOICE_MARKER
                ? translate('[Default Voice]', 'scoped.tts.default_voice')
                : translate('disabled', 'scoped.tts.voice_disabled');
            select.append(new Option(markerLabel, marker));
        }

        block.append(label, select);
        $('#tts_voicemap_block').append(block);

        // Populate voice ID select list
        for (const voiceId of voiceIds) {
            const option = document.createElement('option');
            // Only voices with the app's own names, Novel's and the browser's default one, are translated.
            if (!voiceId.translatable) option.setAttribute('data-i18n-ignore', '');
            option.innerText = voiceId.name;
            option.value = voiceId.name;
            select.append(option);
        }

        this.selectElement = $(select);
        this.selectElement.on('change', args => this.onSelectChange(args));
        this.selectElement.val(this.voiceId);
    }

    onSelectChange(args) {
        this.voiceId = this.selectElement.find(':selected').val();
        updateVoiceMap();
    }
}

/**
 * Init voiceMapEntries for character select list.
 * If an initialization is already in progress, it returns the existing Promise instead of starting a new one.
 * @param {boolean} unrestricted - If true, will include all characters in voiceMapEntries, even if they are not in the current chat.
 * @returns {Promise} A promise that resolves when the initialization is complete.
 */
export function initVoiceMap(unrestricted = false, speakers = []) {
    return requestVoiceMapInitialization(unrestricted, speakers);
}

/**
 * Init voiceMapEntries for character select list.
 * @param {boolean} unrestricted - If true, will include all characters in voiceMapEntries, even if they are not in the current chat.
 */
async function initVoiceMapInternal(unrestricted, speakers, provider, providerName) {
    // Gate initialization if not enabled or TTS Provider not ready. Prevents error popups.
    if (!extension_settings.tts.enabled) {
        return false;
    }
    if (!provider || typeof provider.checkReady !== 'function') {
        throw new Error(formatLocaleSlots(uiText('TTS provider ${0} did not initialize.'), providerName || ''));
    }

    // Keep errors inside extension UI rather than toastr. Toastr errors for TTS are annoying.
    try {
        await provider.checkReady();
    } catch (error) {
        const message = t`The speech provider is not ready. ${shownError(error) || translate(error?.name || 'Error')}`;
        setTtsStatus(message, false);
        throw error;
    }

    setTtsStatus('TTS Provider Loaded', true);

    // Get saved voicemap from provider settings, handling new and old representations
    let voiceMapFromSettings = {};
    if ('voiceMap' in extension_settings.tts[providerName]) {
        // Handle previous representation
        if (typeof extension_settings.tts[providerName].voiceMap === 'string') {
            voiceMapFromSettings = parseVoiceMap(extension_settings.tts[providerName].voiceMap);
            // Handle new representation
        } else if (typeof extension_settings.tts[providerName].voiceMap === 'object') {
            voiceMapFromSettings = extension_settings.tts[providerName].voiceMap;
        }
    }

    // Get voiceIds from provider
    let voiceIdsFromProvider;
    try {
        voiceIdsFromProvider = await provider.fetchTtsVoiceObjects();
    } catch (error) {
        toastr.error('The speech service did not send back its voice list. Try again in a moment.');
        throw error;
    }
    if (!Array.isArray(voiceIdsFromProvider)) {
        throw new Error('TTS Provider failed to return voice ids.');
    }
    if (provider !== ttsProvider || providerName !== ttsProviderName) {
        return false;
    }

    // Preserve the last usable map until all provider readiness work succeeds.
    $('#tts_voicemap_block').empty();
    voiceMapEntries = [];
    const characters = getCharacters(unrestricted, speakers);
    const loadedCharacters = getContext().characters ?? [];

    // Build UI using VoiceMapEntry objects
    for (const character of characters) {
        if (character === 'SillyTavern System') {
            continue;
        }
        // Check provider settings for voiceIds
        let voiceId;
        const savedKey = findSavedVoiceMapKey(character, voiceMapFromSettings, loadedCharacters);
        if (savedKey !== undefined) {
            voiceId = normalizeSavedVoiceId(voiceMapFromSettings[savedKey], voiceIdsFromProvider);
        } else if (character === DEFAULT_VOICE_MARKER) {
            voiceId = DISABLED_VOICE_MARKER;
        } else {
            voiceId = DEFAULT_VOICE_MARKER;
        }
        const voiceMapEntry = new VoiceMapEntry(character, voiceId);
        voiceMapEntry.addUI(voiceIdsFromProvider);
        voiceMapEntries.push(voiceMapEntry);
    }
    updateVoiceMap();
    return true;
}

async function initializeVoiceMapRequest(unrestricted, speakers = []) {
    while (true) {
        const initialChatId = getCurrentChatId();
        const provider = ttsProvider;
        const providerName = ttsProviderName;
        await initVoiceMapInternal(unrestricted, speakers, provider, providerName);
        if (initialChatId === getCurrentChatId() && provider === ttsProvider && providerName === ttsProviderName) {
            return;
        }
    }
}

const requestVoiceMapInitialization = createTtsVoiceMapInitializer(initializeVoiceMapRequest);

export function init() {
    if (ttsShellInitializationPromise) return ttsShellInitializationPromise;
    if (window._ttsExtensionInitialized) return Promise.resolve();
    window._ttsExtensionInitialized = true;
    // Register the capability at activation start so slow shell/provider
    // initialization never leaves early Conversation callers without it.
    registerTtsCapability();
    ttsShellInitializationPromise = initializeTtsExtension();
    return ttsShellInitializationPromise;
}

export function deactivate() {
    stopTtsWorker();
    resetTtsPlayback();
    unregisterTtsCapability?.();
    unregisterTtsCapability = null;
    ttsSettingsVisibilityObserver?.disconnect();
    ttsSettingsVisibilityObserver = null;
}

function loadDeferredTtsProvider(reason) {
    if (ttsDeferredProviderLoadStarted) return;
    ttsDeferredProviderLoadStarted = true;
    void ensureTtsProviderLoaded().catch(error => {
        ttsDeferredProviderLoadStarted = false;
        console.warn('TTS provider initialization failed; it will be retried on demand.', reason, error);
    });
}

function observeTtsSettingsVisibility() {
    const providerHost = document.getElementById('tts_container');
    const drawerHost = providerHost?.closest('.drawer-content');
    const shellPanel = providerHost?.closest('.sb-shell-panel');
    const settingsHost = providerHost?.closest('#extensions_settings');
    const drawerToggle = document.querySelector('#extensions-settings-button > .drawer-toggle');
    const targets = [providerHost, drawerHost, shellPanel, settingsHost]
        .filter((target, index, list) => target instanceof Element && list.indexOf(target) === index);

    if (!targets.length) return;

    if (typeof IntersectionObserver !== 'function') {
        [providerHost, drawerHost, shellPanel, settingsHost, drawerToggle].filter(Boolean).forEach(target => {
            target.addEventListener('click', () => loadDeferredTtsProvider('settings interaction'), { once: true });
        });
        return;
    }

    ttsSettingsVisibilityObserver?.disconnect();
    ttsSettingsVisibilityObserver = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        ttsSettingsVisibilityObserver?.disconnect();
        ttsSettingsVisibilityObserver = null;
        loadDeferredTtsProvider('settings visible');
    });
    for (const target of targets) ttsSettingsVisibilityObserver.observe(target);
}

async function initializeTtsExtension() {
    async function addExtensionControls() {
        const settingsHtml = $(await renderExtensionTemplateAsync('tts', 'settings'));
        $('#tts_container').append(settingsHtml);
        $('#tts_refresh').on('click', onRefreshClick);
        $('#tts_enabled').on('click', onEnableClick);
        $('#tts_narrate_dialogues').on('click', onNarrateDialoguesClick);
        $('#tts_narrate_quoted').on('click', onNarrateQuotedClick);
        $('#tts_narrate_translated_only').on('click', onNarrateTranslatedOnlyClick);
        $('#tts_skip_codeblocks').on('click', onSkipCodeblocksClick);
        $('#tts_skip_tags').on('click', onSkipTagsClick);
        $('#tts_pass_asterisks').on('click', onPassAsterisksClick);
        $('#tts_auto_generation').on('click', onAutoGenerationClick);
        $('#tts_periodic_auto_generation').on('click', onPeriodicAutoGenerationClick);
        $('#tts_narrate_by_paragraphs').on('click', onNarrateByParagraphsClick);
        $('#tts_narrate_user').on('click', onNarrateUserClick);
        $('#tts_multi_voice_enabled').on('click', onMultiVoiceClick);
        $('#tts_apply_regex').on('change', onApplyRegexChange);
        $('#tts_regex_pattern').on('input', onRegexPatternChange);

        $('#playback_rate').on('input', function () {
            const value = $(this).val();
            const formattedValue = Number(value).toFixed(2);
            extension_settings.tts.playback_rate = value;
            $('#playback_rate_counter').val(formattedValue);
            saveSettingsDebounced();
        });

        $('#tts_voices').on('click', onTtsVoicesClick);
        for (const provider in ttsProviders) {
            const opt = $('<option />').val(provider).text(provider);
            if (provider !== 'System') {
                opt.attr('data-i18n-ignore', '');
            }
            $('#tts_provider').append(opt);
        }
        $('#tts_provider').on('change', onTtsProviderChange);
        $(document).on('click', '.mes_narrate', onNarrateOneMessage);
    }
    await addExtensionControls(); // No init dependencies
    loadSettings(); // Depends on Extension Controls and loadTtsProvider
    // Shell/listeners never wait on provider readiness. A provider failure is
    // logged and retried by the next narration/readiness request.
    // Disabled TTS must not download a provider module during cold start.
    if (extension_settings.tts.enabled) {
        ttsProviderReadinessPromise = loadTtsProvider(extension_settings.tts.currentProvider);
        void ttsProviderReadinessPromise.catch(error => {
            console.warn('TTS provider initialization failed; it will be retried on demand.', error);
        });
    } else {
        observeTtsSettingsVisibility();
    }
    addAudioControl(); // Depends on Extension Controls
    syncTtsWorker();
    eventSource.on(event_types.SETTINGS_UPDATED, syncTtsWorker);
    eventSource.on(event_types.MESSAGE_SWIPED, resetTtsPlayback);
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.MESSAGE_DELETED, onMessageDeleted);
    eventSource.on(event_types.GROUP_UPDATED, onChatChanged);
    eventSource.on(event_types.GENERATION_STARTED, onGenerationStarted);
    eventSource.on(event_types.GENERATION_ENDED, onGenerationEnded);
    eventSource.makeLast(event_types.CHARACTER_MESSAGE_RENDERED, (messageId) => onMessageEvent(messageId));
    eventSource.makeLast(event_types.USER_MESSAGE_RENDERED, (messageId) => onMessageEvent(messageId));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'speak',
        callback: async (args, value) => {
            await onNarrateText(args, value);
            return '';
        },
        aliases: ['narrate', 'tts'],
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'voice',
                description: 'character voice name',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
                enumProvider: () => Object.keys(voiceMap).map(voiceName => new SlashCommandEnumValue(voiceName, null, enumTypes.enum, enumIcons.voice)),
            }),
        ],
        unnamedArgumentList: [
            new SlashCommandArgument(
                'text', [ARGUMENT_TYPE.STRING], true,
            ),
        ],
        helpString: `
            <div>
                Narrate any text using currently selected character's voice.
            </div>
            <div>
                Use <code>voice="Character Name"</code> argument to set other voice from the voice map.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code>/speak voice="Donald Duck" Quack!</code></pre>
                    </li>
                </ul>
            </div>
        `,
    }));

    document.body.appendChild(audioElement);
}

let modeKokoro = null;

// A private Kokoro voice for other modes (Boxes & Kitties). It never reads or
// writes the chat TTS settings, provider or playback queue.
function privateKokoro() {
    modeKokoro ||= import('./kokoro.js').then(module => new module.KokoroTtsProvider()).catch(error => {
        modeKokoro = null;
        throw error;
    });
    return modeKokoro;
}

async function synthesiseKokoro(text, voiceName, { signal } = {}) {
    const provider = await privateKokoro();
    const blobs = [];
    for await (const response of provider.generateTts(String(text || ''), voiceName)) {
        if (signal?.aborted) break;
        blobs.push(await response.blob());
    }
    return blobs;
}

function registerTtsCapability() {
    unregisterTtsCapability?.();
    unregisterTtsCapability = registerExtensionCapability('tts', Object.freeze({
        ensureReady: ensureTtsInitialized,
        narrateTtsMessage,
        playPreparedAudio,
        beginPlayback,
        stopPlayback: resetTtsPlayback,
        isPlaying: () => !audioElement.paused || isTtsProcessing(),
        synthesise: synthesiseKokoro,
        kokoroVoices: async () => [...(await privateKokoro()).voices],
    }));
}

export {
    createTtsProviderLoadQueue,
    createTtsVoiceMapInitializer,
    pumpAsyncTtsResponses,
};
