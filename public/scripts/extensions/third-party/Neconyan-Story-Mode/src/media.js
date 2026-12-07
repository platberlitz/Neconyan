/**
 * Story Studio media: Read Aloud (the host's text to speech) and Illustrate passage
 * (Quick Image Gen). Both talk to those extensions only through the capabilities they
 * publish in the host's extension registry, so Story Mode never imports their modules:
 * a missing or switched-off extension just means a toast.
 *
 * Illustrations live in `message.extra.story_mode.illustrations` as `{ url, prompt, at }`.
 * Their figures sit in `.mes_block` above `.mes_text`, never inside it, so the prose,
 * the manuscript and every text offset stay exactly as they were.
 */

import { captureSource, sourceIsCurrent } from './state-contract.js';
import * as api from './api.js';
import { BODY_CLASS, EXTRA_KEY, isManuscriptBlock } from './core.js';
import { button, h, iconButton } from './dom.js';

export const MAX_ILLUSTRATIONS = 4;
export const MAX_PROMPT_LENGTH = 600;
export const DISTILLED_PROMPT_LENGTH = 400;
const READ_POLL_MS = 400;
const START_WAIT_MS = 10000;
const IMAGE_FOLDER = 'StoryStudio';
const MAX_REMOTE_URL = 2048;

// ---------------------------------------------------------------- host capabilities

/** The host's capability registry (public/scripts/neconyan-conversation/extension-capabilities.js), read without importing it. */
const CAPABILITY_REGISTRY = Symbol.for('neconyan.extensionCapabilities');

function capability(name) {
    try {
        return globalThis[CAPABILITY_REGISTRY]?.get?.(name) ?? null;
    } catch {
        return null;
    }
}

function ttsCapability() {
    const tts = capability('tts');
    return typeof tts?.narrateTtsMessage === 'function' && typeof tts.stopPlayback === 'function' && typeof tts.isPlaying === 'function' ? tts : null;
}

function imageCapability() {
    const qig = capability('quick-image-gen');
    return typeof qig?.generateImage === 'function' ? qig : null;
}

function extensionSwitchedOff(name) {
    const disabled = api.ctx().extensionSettings?.disabledExtensions;
    return Array.isArray(disabled) && disabled.some((entry) => entry === name || String(entry).endsWith(`/${name}`));
}

// ---------------------------------------------------------------- pure text helpers

const THINKING_BLOCKS = /<(think|thinking|reasoning|reflection)\b[^>]*>[\s\S]*?<\/\1\s*>/giu;
const FENCED_CODE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/gmu;
const BLOCK_TAGS = /<\/?(?:p|div|br|li|ul|ol|h[1-6]|blockquote|section|article|tr|hr)\b[^>]*>/giu;
const ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', hellip: '…', mdash: '-', ndash: '-', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' });

function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (match, code) => {
        if (code[0] === '#') {
            const value = code[1] === 'x' || code[1] === 'X' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
            return Number.isFinite(value) && value > 0 && value < 0x110000 ? String.fromCodePoint(value) : '';
        }
        return ENTITIES[code.toLowerCase()] ?? match;
    });
}

/**
 * The passage as a reader hears it: the message text the manuscript uses, with thinking
 * blocks, code, HTML and Markdown markers taken out. Emphasis markers go too, so text
 * to speech never drops italic prose as 'text inside asterisks'.
 */
export function spokenPassageText(text) {
    let out = String(text ?? '').replace(/\r\n?/gu, '\n');
    out = out.replace(THINKING_BLOCKS, '')
        .replace(/<!--[\s\S]*?-->/gu, '')
        .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, '')
        .replace(FENCED_CODE, '')
        .replace(BLOCK_TAGS, '\n')
        .replace(/<[^>\n]+>/gu, '');
    out = decodeEntities(out)
        .replace(/!\[[^\]\n]*\]\([^)\n]*\)/gu, '')
        .replace(/\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/gu, '$1')
        .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gmu, '')
        .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gmu, '')
        .replace(/^[ \t]*>[ \t]?/gmu, '')
        .replace(/~~(\S(?:[\s\S]*?\S)?)~~/gu, '$1')
        .replace(/(\*{1,3}|_{1,3})(\S(?:[\s\S]*?\S)?)\1/gu, '$2')
        .replace(/\*+/gu, '')
        .replace(/`+/gu, '')
        .replace(/[ \t]{2,}/gu, ' ')
        .replace(/[ \t]+([.,;:!?])/gu, '$1')
        .replace(/[ \t]+\n/gu, '\n')
        .replace(/\n{3,}/gu, '\n\n');
    return out.trim();
}

const SETTING_WORDS = new Set(('harbour harbor port dock docks pier quay beach shore coast sea ocean lake river stream bridge forest wood woods '
    + 'meadow field fields hill hills mountain mountains valley cliff cliffs cave desert dunes garden gardens park street streets alley lane road '
    + 'market square city town village castle tower palace temple shrine church chapel cathedral ruins library study kitchen bedroom room '
    + 'hall hallway corridor stairs staircase cellar attic tavern inn pub bar cafe shop office station platform train carriage ship boat deck '
    + 'cabin camp campfire battlefield courtyard rooftop roof balcony window fireplace hearth school classroom hospital laboratory lab '
    + 'spaceship cockpit bridgehouse farm barn orchard swamp marsh jungle island glacier tundra graveyard cemetery crypt dungeon throne '
    + 'ballroom theatre theater stage arena workshop forge mill lighthouse').split(' '));
const ATMOSPHERE_WORDS = new Set(('dawn sunrise morning noon afternoon dusk sunset twilight evening night midnight moon moonlight moonlit starlight '
    + 'stars sun sunlight sunlit candle candles candlelight lantern lanterns lamp lamplight torch torchlight fire firelight embers neon shadow '
    + 'shadows fog mist misty rain rainy storm thunder lightning snow snowfall frost ice wind clouds smoke haze dust').split(' '));
const DETAIL_WORDS = new Set(('red crimson scarlet blue azure green emerald gold golden silver black white grey gray amber violet purple pink '
    + 'copper brass pale dark bright glowing gleaming wet cracked broken velvet silk leather iron steel stone wooden marble glass mirror '
    + 'cloak coat dress gown armour armor sword blade dagger knife gun rifle book books map letter crown ring necklace mask hood horse dragon '
    + 'cat dog bird birds flowers roses tree trees table chair bed door gate wall walls floor ceiling cup tea wine bottle hair eyes face hands').split(' '));
const MOOD_WORDS = Object.freeze({
    tense: ['blood', 'scream', 'screamed', 'knife', 'sword', 'gun', 'chase', 'ran', 'run', 'running', 'fear', 'danger', 'fight', 'fought', 'storm', 'thunder', 'panic', 'trembling'],
    melancholy: ['rain', 'grey', 'gray', 'tears', 'wept', 'alone', 'empty', 'cold', 'grave', 'mourning', 'lonely', 'faded', 'loss'],
    serene: ['quiet', 'calm', 'still', 'gentle', 'soft', 'dawn', 'meadow', 'garden', 'peaceful', 'drifted'],
    warm: ['laugh', 'laughed', 'smile', 'smiled', 'hearth', 'fireplace', 'sunlight', 'golden', 'warm', 'embrace', 'tea'],
    eerie: ['shadow', 'shadows', 'whisper', 'whispered', 'silent', 'moonlight', 'ruins', 'cellar', 'fog', 'mist', 'midnight', 'crypt', 'graveyard'],
    romantic: ['kiss', 'kissed', 'candlelight', 'roses', 'blush', 'blushed', 'lips', 'held'],
    epic: ['battle', 'army', 'castle', 'throne', 'dragon', 'mountain', 'mountains', 'banner', 'banners', 'legion'],
});
const SPEECH_TAG = /^(?:\p{L}+\s+){0,2}(?:said|says|asked|asks|whispered|replied|murmured|shouted|called|answered|added|muttered|cried|snapped|breathed|told|began|continued|went on)\b/iu;

/** Spoken lines in any common quote style, so the picture never tries to draw dialogue. */
function withoutDialogue(text) {
    return text
        .replace(/“[^”]*”/gu, ' ')
        .replace(/"[^"\n]*"/gu, ' ')
        .replace(/«[^»]*»/gu, ' ')
        .replace(/[「『][^」』]*[」』]/gu, ' ')
        .replace(/‘(?:[^’\n]|’(?=\p{L}))*’(?!\p{L})/gu, ' ')
        .replace(/(^|[\s([{-])'(?:[^'\n]|'(?=\p{L}))*'(?!\p{L})/gmu, '$1 ');
}

function clipWords(text, limit) {
    const value = String(text ?? '').trim();
    if (value.length <= limit) return value;
    const cut = value.slice(0, limit);
    const comma = cut.lastIndexOf(', ');
    const space = cut.lastIndexOf(' ');
    const at = comma > limit * 0.6 ? comma : space > limit * 0.5 ? space : limit;
    return cut.slice(0, at).replace(/[\s,;:-]+$/u, '');
}

function words(text) {
    return String(text ?? '').toLowerCase().match(/\p{L}+/gu) ?? [];
}

function stripQuoteMarks(text) {
    return text.replace(/["“”«»「」『』]/gu, '').replace(/(^|[^\p{L}])['‘’]|['‘’](?=[^\p{L}]|$)/gu, '$1');
}

/**
 * A picture description distilled from a passage: the sentences with the most concrete
 * visual words (places, light, weather, colours, objects), the setting and the mood,
 * with dialogue taken out. Plain and bounded, ready for the writer to edit.
 */
export function distilVisualPrompt(text, { characterName = '', maxLength = DISTILLED_PROMPT_LENGTH } = {}) {
    const limit = Math.max(40, Math.min(MAX_PROMPT_LENGTH, Number(maxLength) || DISTILLED_PROMPT_LENGTH));
    const name = stripQuoteMarks(String(characterName ?? '').replace(/\s+/gu, ' ').trim()).slice(0, 60);
    const prose = withoutDialogue(spokenPassageText(text));
    const sentences = prose
        .split(/(?<=[.!?…])\s+|\n+/u)
        .map((sentence) => sentence
            .replace(/^[\s,;:.!?…-]+/u, '')
            .replace(/\s+/gu, ' ')
            .replace(/\s+([,;:.!?])/gu, '$1')
            .replace(/^(?:and|but|then|so|yet|or)\s+/iu, '')
            .replace(/[\s.!?…,;:-]+$/u, '')
            .trim())
        .filter((sentence) => words(sentence).length >= 3 && !(SPEECH_TAG.test(sentence) && sentence.length < 60));

    const scored = sentences.map((sentence, index) => {
        const list = words(sentence);
        const score = list.reduce((sum, word) => sum + (SETTING_WORDS.has(word) || ATMOSPHERE_WORDS.has(word) ? 2 : DETAIL_WORDS.has(word) ? 1 : 0), 0);
        return { sentence, index, score };
    });
    let chosen = scored.filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 3);
    if (!chosen.length) chosen = scored.slice(0, 2);
    chosen.sort((a, b) => a.index - b.index);
    const scenes = chosen.map((item) => clipWords(item.sentence, 160));

    const all = words(prose);
    const shown = new Set(words(scenes.join(' ')));
    const unique = (set) => [...new Set(all.filter((word) => set.has(word) && !shown.has(word)))];
    const setting = unique(SETTING_WORDS).slice(0, 3);
    const atmosphere = unique(ATMOSPHERE_WORDS).slice(0, 3);
    const counts = Object.entries(MOOD_WORDS)
        .map(([mood, cues]) => [mood, all.filter((word) => cues.includes(word)).length])
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([mood]) => mood);

    const parts = [name, ...scenes, setting.join(', '), atmosphere.join(', '), counts.length ? [counts.join(' and '), 'mood'].join(' ') : '']
        .map((part) => stripQuoteMarks(part).replace(/\s+/gu, ' ').trim())
        .filter(Boolean);
    return clipWords(parts.join(', '), limit);
}

/** Cleans a prompt the writer typed: one line of plain text, bounded. */
export function normalizeIllustrationPrompt(prompt) {
    return clipWords(String(prompt ?? '').replace(/\s+/gu, ' ').trim(), MAX_PROMPT_LENGTH);
}

/** Image addresses an illustration may point at: saved user images, or an https address. */
export function isSafeIllustrationUrl(url) {
    const value = String(url ?? '');
    if (/^\/?user\/images\/[^\s"'<>\\?#]+\.(?:png|jpe?g|webp|gif|bmp|jfif)$/iu.test(value) && !value.includes('..')) return true;
    return value.length <= MAX_REMOTE_URL && /^https:\/\/[^\s"'<>\\]+$/iu.test(value);
}

// ---------------------------------------------------------------- stored illustrations

/** The passage's illustrations, oldest first, with anything malformed dropped. */
export function getIllustrations(message) {
    const list = message?.extra?.[EXTRA_KEY]?.illustrations;
    if (!Array.isArray(list)) return [];
    return list
        .filter((item) => item && typeof item === 'object' && isSafeIllustrationUrl(item.url))
        .map((item) => ({ url: String(item.url), prompt: normalizeIllustrationPrompt(item.prompt), at: Number(item.at) || 0 }))
        .slice(-MAX_ILLUSTRATIONS);
}

function writeIllustrations(message, list) {
    const apply = (holder) => {
        if (!holder.extra || typeof holder.extra !== 'object') holder.extra = {};
        const state = holder.extra[EXTRA_KEY] && typeof holder.extra[EXTRA_KEY] === 'object' ? holder.extra[EXTRA_KEY] : {};
        if (list.length) {
            holder.extra[EXTRA_KEY] = { ...state, illustrations: list.map((item) => ({ ...item })) };
        } else if (holder.extra[EXTRA_KEY]) {
            delete state.illustrations;
            if (Object.keys(state).length === 0) delete holder.extra[EXTRA_KEY];
        }
    };
    apply(message);
    // The shown version keeps its own copy, as the host does for every extra, so switching versions and back keeps them.
    const info = Array.isArray(message.swipe_info) && Number.isInteger(message.swipe_id) ? message.swipe_info[message.swipe_id] : null;
    if (info && typeof info === 'object') apply(info);
}

/** Adds one illustration, keeping only the newest MAX_ILLUSTRATIONS. Returns the stored entry, or null. */
export function addIllustration(message, { url, prompt = '', at = Date.now() } = {}) {
    if (!message || !isSafeIllustrationUrl(url)) return null;
    const entry = { url: String(url), prompt: normalizeIllustrationPrompt(prompt), at: Number(at) || Date.now() };
    const list = [...getIllustrations(message).filter((item) => item.url !== entry.url), entry].slice(-MAX_ILLUSTRATIONS);
    writeIllustrations(message, list);
    return entry;
}

/** Drops the illustration stamped `at` (or with that url). Returns true when one went. */
export function removeIllustrationFrom(message, key) {
    const list = getIllustrations(message);
    const next = list.filter((item) => item.at !== key && item.url !== key);
    if (next.length === list.length) return false;
    writeIllustrations(message, next);
    return true;
}

// ---------------------------------------------------------------- DOM lookups

function chat() {
    return api.ctx().chat ?? [];
}

function storyOn() {
    return Boolean(globalThis.document?.body?.classList.contains(BODY_CLASS));
}

function chatRoot() {
    return globalThis.document?.getElementById('chat') ?? null;
}

function messageElements(root = globalThis.document) {
    const scope = !root || root === globalThis.document ? chatRoot() : root;
    if (!scope) return [];
    const list = [...scope.querySelectorAll('.mes[mesid]')];
    if (scope.matches?.('.mes[mesid]')) list.unshift(scope);
    return list;
}

function messageElement(mesId) {
    return messageElements().find((node) => Number(node.getAttribute('mesid')) === Number(mesId)) ?? null;
}

function directChildren(parent, attribute) {
    return [...parent.children].filter((node) => node.hasAttribute(attribute));
}

let renderFrame = 0;

function scheduleRender() {
    if (!storyOn() || renderFrame) return;
    const run = () => {
        renderFrame = 0;
        if (!storyOn()) return;
        try {
            renderIllustrations();
            syncReadingIndicator();
        } catch (error) {
            console.warn('[Story Mode] Could not place the passage media.', error);
        }
    };
    if (typeof globalThis.requestAnimationFrame === 'function') {
        renderFrame = globalThis.requestAnimationFrame(run);
    } else {
        renderFrame = -1;
        queueMicrotask(run);
    }
}

// ---------------------------------------------------------------- Read Aloud

/** `{ message, chat, mesId, state: 'starting' | 'playing', timer }` while a passage is read. */
let reading = null;
let startChain = Promise.resolve();
const readListeners = new Set();

function readingIndex(entry = reading) {
    if (!entry) return null;
    const list = chat();
    if (list !== entry.chat) return null;
    const index = list.indexOf(entry.message);
    return index >= 0 ? index : null;
}

function readingSnapshot() {
    return { mesId: readingIndex(), active: Boolean(reading), state: reading?.state ?? null };
}

function emitReading() {
    const snapshot = readingSnapshot();
    for (const listener of [...readListeners]) {
        try {
            listener(snapshot);
        } catch (error) {
            console.warn('[Story Mode] A Read Aloud listener failed.', error);
        }
    }
}

/** Calls `listener({ mesId, active, state })` whenever reading starts, plays or stops. Returns an unsubscribe function. */
export function onReadAloudChange(listener) {
    if (typeof listener !== 'function') return () => {};
    readListeners.add(listener);
    return () => readListeners.delete(listener);
}

/** True while any passage (or passage `mesId`) is being read aloud, including while the voice is starting. */
export function isReadingAloud(mesId) {
    if (!reading) return false;
    if (mesId === undefined || mesId === null) return true;
    return readingIndex() === Number(mesId);
}

function readingBar(entry) {
    const bar = h('div', 'sbstory-reading-bar', '', { role: 'status', 'aria-live': 'polite', 'data-sbstory-reading-bar': true, dataset: { sbstoryState: entry.state } });
    bar.append(h('i', 'fa-solid fa-volume-high sbstory-reading-icon', '', { 'aria-hidden': 'true' }));
    bar.append(h('span', 'sbstory-reading-label', entry.state === 'starting' ? 'Starting the voice...' : 'Reading aloud'));
    bar.append(button('Stop', { className: 'sbstory-reading-stop', title: 'Stop reading aloud', onClick: () => stopReadAloud() }));
    return bar;
}

/** Puts the reading marker and its Stop bar on the passage being read, and takes them off every other one. */
export function syncReadingIndicator() {
    const doc = chatRoot();
    if (!doc) return;
    const index = storyOn() ? readingIndex() : null;
    for (const node of doc.querySelectorAll('[data-sbstory-reading]')) {
        if (Number(node.getAttribute('mesid')) !== index) node.removeAttribute('data-sbstory-reading');
    }
    for (const node of doc.querySelectorAll('[data-sbstory-reading-bar]')) {
        const owner = node.closest?.('.mes[mesid]');
        if (index === null || Number(owner?.getAttribute('mesid')) !== index || node.dataset.sbstoryState !== reading?.state) node.remove();
    }
    if (index === null) return;
    const mes = messageElement(index);
    if (!mes) return;
    if (mes.getAttribute('data-sbstory-reading') !== 'true') mes.setAttribute('data-sbstory-reading', 'true');
    const block = mes.querySelector('.mes_block');
    const text = block?.querySelector('.mes_text');
    if (!block || !text || text.parentElement !== block) return;
    const bar = directChildren(block, 'data-sbstory-reading-bar')[0] ?? readingBar(reading);
    if (bar.nextElementSibling !== text || bar.parentElement !== block) block.insertBefore(bar, text);
}

function finishReading(entry, { stopVoice = false } = {}) {
    if (!entry || reading !== entry) return;
    clearInterval(entry.timer);
    reading = null;
    if (stopVoice) {
        try {
            ttsCapability()?.stopPlayback();
        } catch (error) {
            console.warn('[Story Mode] Could not stop the voice.', error);
        }
    }
    syncReadingIndicator();
    emitReading();
}

/** Stops the passage being read aloud. Other narration from the TTS extension is left alone. */
export function stopReadAloud() {
    if (!reading) return false;
    finishReading(reading, { stopVoice: true });
    return true;
}

function speakerFor(message) {
    const context = api.ctx();
    // A block the writer typed is still narration: read it in the story's voice, not the persona's.
    return String((message.is_user ? context.name2 : message.name) || message.name || context.name2 || '').trim() || '[Default Voice]';
}

function watchPlayback(entry, tts) {
    let idle = 0;
    entry.timer = setInterval(() => {
        if (reading !== entry) {
            clearInterval(entry.timer);
            return;
        }
        let playing = false;
        try {
            playing = Boolean(tts.isPlaying());
        } catch {
            playing = false;
        }
        // Two quiet checks in a row, so the gap between two spoken paragraphs is not taken for the end.
        idle = playing ? 0 : idle + 1;
        if (idle >= 2) finishReading(entry);
    }, READ_POLL_MS);
}

/**
 * Reads passage `mesId` aloud with the TTS extension. Pressing it again on the passage
 * being read stops it. Resolves to true when the voice started.
 */
export async function readAloud(mesId) {
    const index = Number(mesId);
    const list = chat();
    const message = list[index];
    if (!Number.isInteger(index) || !isManuscriptBlock(message)) return false;
    if (isReadingAloud(index)) {
        stopReadAloud();
        return false;
    }
    const settings = api.ctx().extensionSettings?.tts;
    const tts = ttsCapability();
    if (!tts || settings?.enabled !== true) {
        if (!tts && extensionSwitchedOff('tts')) {
            api.toast('warning', 'Read Aloud needs the TTS extension. Turn it on in Manage extensions, then try again.');
        } else if (!tts && settings?.enabled === true) {
            api.toast('info', 'Text to speech is still loading. Try again in a moment.');
        } else {
            api.toast('warning', 'Read Aloud needs text to speech. Tick Enabled in Extensions > Built-in > TTS, then try again.');
        }
        return false;
    }
    const text = spokenPassageText(message.mes);
    if (!text) {
        api.toast('info', 'This passage has no text to read.');
        return false;
    }
    stopReadAloud();
    const entry = { message, chat: list, state: 'starting', timer: 0 };
    reading = entry;
    syncReadingIndicator();
    emitReading();

    // One start at a time: the TTS extension resets its queue when a manual narration begins,
    // so a slow earlier start must settle before the next one is sent.
    const previous = startChain;
    let release;
    startChain = new Promise((resolve) => { release = resolve; });
    try {
        // A start that never settles (a provider that hangs) must not hold every later one.
        let wait = 0;
        await Promise.race([previous, new Promise((resolve) => { wait = setTimeout(resolve, START_WAIT_MS); })]);
        clearTimeout(wait);
        if (reading !== entry) return false;
        const started = await tts.narrateTtsMessage(
            { name: speakerFor(message), mes: text, is_user: false, is_system: false, extra: {} },
            { manual: true, force: true, propagateErrors: true, unrestrictedVoiceMap: true },
        );
        if (reading !== entry) {
            // Stopped (or replaced) while the voice was loading.
            if (started) tts.stopPlayback();
            return false;
        }
        if (!started) {
            // The TTS extension explains why itself (no voice for this character, nothing to say).
            finishReading(entry);
            return false;
        }
        entry.state = 'playing';
        watchPlayback(entry, tts);
        syncReadingIndicator();
        emitReading();
        return true;
    } catch (error) {
        console.warn('[Story Mode] Read Aloud failed.', error);
        if (reading === entry) {
            finishReading(entry);
            api.toast('warning', 'The passage could not be read aloud. Check the TTS settings, then try again.');
        }
        return false;
    } finally {
        release();
    }
}

// ---------------------------------------------------------------- Illustrate passage

/** `{ message, chat, controller, prompt }` while an illustration is being made. */
let illustrating = null;

export function isIllustrating(mesId) {
    if (!illustrating) return false;
    if (mesId === undefined || mesId === null) return true;
    return chat() === illustrating.chat && chat().indexOf(illustrating.message) === Number(mesId);
}

/** Stops the illustration being made. Nothing is stored. */
export function stopIllustration() {
    if (!illustrating) return false;
    illustrating.controller.abort();
    return true;
}

function uploadHeaders() {
    const headers = api.ctx().getRequestHeaders?.() ?? { 'Content-Type': 'application/json' };
    return { 'Content-Type': 'application/json', ...headers };
}

function base64FromBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

const FORMATS = Object.freeze({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' });

async function uploadImage(base64, format, signal) {
    const stamp = new Date().toISOString().replace(/[^0-9]/gu, '').slice(0, 14);
    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: uploadHeaders(),
        body: JSON.stringify({ image: base64, format, ch_name: IMAGE_FOLDER, filename: ['story', stamp, Math.random().toString(36).slice(2, 8)].join('-') }),
        signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || typeof data?.path !== 'string') throw new Error(data?.error || 'The illustration could not be saved to your user images.');
    const path = data.path.replace(/\\/gu, '/').replace(/^\/?/u, '/');
    if (!isSafeIllustrationUrl(path)) throw new Error('The illustration could not be saved to your user images.');
    return path;
}

/**
 * Turns what Quick Image Gen returned into an address worth keeping in the chat: a saved
 * user image stays as it is; inline or temporary images are saved to user images first,
 * so the chat file never carries the picture's bytes.
 */
export async function persistIllustrationImage(url, { signal } = {}) {
    const value = String(url ?? '').trim();
    if (/^\/?user\/images\//iu.test(value)) {
        if (isSafeIllustrationUrl(value)) return value.replace(/^\/?/u, '/');
        throw new Error('Quick Image Gen returned an image address Story Studio cannot use.');
    }
    const inline = /^data:(image\/[a-z+.-]+);base64,([a-z0-9+/=\s]+)$/iu.exec(value);
    if (inline) {
        const format = FORMATS[inline[1].toLowerCase()];
        if (!format) throw new Error('Quick Image Gen returned an image type Story Studio cannot save.');
        return uploadImage(inline[2].replace(/\s+/gu, ''), format, signal);
    }
    let parsed = null;
    try {
        parsed = new URL(value, globalThis.location?.href);
    } catch {
        parsed = null;
    }
    if (!parsed || !['blob:', 'https:', 'http:'].includes(parsed.protocol)) {
        throw new Error('Quick Image Gen returned an image address Story Studio cannot use.');
    }
    try {
        const response = await fetch(parsed.href, { signal });
        if (!response.ok) throw new Error('The illustration could not be downloaded.');
        const blob = await response.blob();
        const format = FORMATS[String(blob.type).toLowerCase()];
        if (!format) throw new Error('Quick Image Gen returned an image type Story Studio cannot save.');
        return await uploadImage(base64FromBuffer(await blob.arrayBuffer()), format, signal);
    } catch (error) {
        if (signal?.aborted) throw error;
        // A provider link that cannot be copied (cross-site) is still worth keeping when it is https.
        if (isSafeIllustrationUrl(parsed.href) && parsed.protocol === 'https:') return parsed.href;
        throw error;
    }
}

function qigMissingToast() {
    api.toast('warning', 'Illustrate passage needs Quick Image Gen. Turn it on in Manage extensions, then set up an image provider.');
}

/**
 * Makes an illustration for passage `mesId` with Quick Image Gen and keeps it on the passage.
 * `prompt` defaults to the distilled description. Pass `signal` to cancel. Resolves to the stored
 * `{ url, prompt, at }`, or null when it was stopped, failed or could not be kept.
 */
export async function illustratePassage(mesId, { prompt, signal } = {}) {
    const index = Number(mesId);
    const list = chat();
    const message = list[index];
    if (!Number.isInteger(index) || !isManuscriptBlock(message)) return null;
    if (illustrating) {
        api.toast('info', 'An illustration is already being made. Stop it or wait for it to finish.');
        return null;
    }
    const text = normalizeIllustrationPrompt(prompt ?? distilVisualPrompt(message.mes, { characterName: speakerFor(message) }));
    if (!text) {
        api.toast('info', 'Describe the picture first.');
        return null;
    }
    const qig = imageCapability();
    if (!qig) {
        qigMissingToast();
        return null;
    }
    const controller = new AbortController();
    const forward = () => controller.abort();
    if (signal?.aborted) return null;
    signal?.addEventListener?.('abort', forward, { once: true });
    const run = { message, chat: list, source: captureSource(api.ctx()), revision: JSON.stringify(message), controller, prompt: text };
    illustrating = run;
    scheduleRender();
    try {
        const entry = await qig.generateImage(text, '', { signal: controller.signal });
        if (controller.signal.aborted) return null;
        if (!entry?.url) throw new Error('Quick Image Gen returned no image.');
        const url = await persistIllustrationImage(entry.url, { signal: controller.signal });
        if (controller.signal.aborted) return null;
        if (!sourceIsCurrent(run.source, api.ctx()) || list[index] !== message || JSON.stringify(message) !== run.revision) {
            api.toast('info', 'The chat changed, so the illustration was not added. It is kept in your user images.');
            return null;
        }
        const previous = getIllustrations(message);
        const stored = addIllustration(message, { url, prompt: text, at: Date.now() });
        if (!stored) throw new Error('The illustration address could not be kept.');
        const staged = JSON.stringify(getIllustrations(message));
        try {
            if (await api.ctx().saveChat({ throwOnError: true }) !== true) throw new Error('Save declined.');
        } catch (error) {
            if (JSON.stringify(getIllustrations(message)) === staged) writeIllustrations(message, previous);
            console.warn('[Story Mode] Could not save the illustration.', error);
            api.toast('error', 'The image is in your user images. Its passage could not be saved.');
            return null;
        }
        return sourceIsCurrent(run.source, api.ctx()) ? stored : null;
    } catch (error) {
        if (controller.signal.aborted || error?.name === 'AbortError') return null;
        console.warn('[Story Mode] Illustrate passage failed.', error);
        const detail = String(error?.message ?? '').trim().slice(0, 240);
        api.toast('error', ['The illustration could not be made.', detail].filter(Boolean).join(' '));
        return null;
    } finally {
        signal?.removeEventListener?.('abort', forward);
        if (illustrating === run) illustrating = null;
        scheduleRender();
    }
}

let openSheet = null;

/**
 * Opens the Illustrate sheet for passage `mesId`: a host popup with the distilled
 * description in an editable box, and Generate / Cancel. Resolves to the stored
 * illustration, or null when cancelled or unavailable.
 */
export async function openIllustrateSheet(mesId) {
    const index = Number(mesId);
    const list = chat();
    const message = list[index];
    if (!Number.isInteger(index) || !isManuscriptBlock(message)) return null;
    if (illustrating) {
        api.toast('info', 'An illustration is already being made. Stop it or wait for it to finish.');
        return null;
    }
    if (!imageCapability()) {
        qigMissingToast();
        return null;
    }
    if (openSheet) return null;
    const context = api.ctx();
    const prefill = distilVisualPrompt(message.mes, { characterName: speakerFor(message) });
    const content = h('div', 'sbstory-illustrate-sheet');
    content.append(h('h3', 'sbstory-illustrate-title', 'Illustrate passage'));
    content.append(h('p', 'sbstory-illustrate-hint', 'Edit the picture description, then generate. Quick Image Gen uses its current provider and style.'));
    const type = context.POPUP_TYPE?.INPUT ?? 3;
    const options = { okButton: 'Generate', cancelButton: 'Cancel', rows: 6, leftAlign: true, placeholder: 'Describe the picture' };
    let result;
    try {
        if (typeof context.Popup === 'function') {
            const popup = new context.Popup(content, type, prefill, options);
            popup.dlg?.classList?.add('sbstory-illustrate-popup');
            popup.mainInput?.setAttribute?.('aria-label', 'Picture description');
            openSheet = popup;
            result = await popup.show();
        } else if (typeof context.callGenericPopup === 'function') {
            openSheet = true;
            result = await context.callGenericPopup(content, type, prefill, options);
        } else {
            api.toast('error', 'The Illustrate sheet could not open.');
            return null;
        }
    } finally {
        openSheet = null;
    }
    if (typeof result !== 'string' || !result.trim()) return null;
    const now = chat();
    const at = now === list ? now.indexOf(message) : -1;
    if (at < 0) {
        api.toast('info', 'That passage is no longer in the chat.');
        return null;
    }
    return illustratePassage(at, { prompt: result });
}

/** Removes one illustration from passage `mesId` (by its `at` stamp or url) and saves the chat. */
export async function removeIllustration(mesId, key) {
    const message = chat()[Number(mesId)];
    const previous = message && getIllustrations(message);
    if (!message || !removeIllustrationFrom(message, key)) return false;
    const staged = JSON.stringify(getIllustrations(message));
    renderIllustrations();
    try {
        if (await api.ctx().saveChat({ throwOnError: true }) !== true) throw new Error('Save declined.');
    } catch (error) {
        console.warn('[Story Mode] Could not save after removing the illustration.', error);
        if (JSON.stringify(getIllustrations(message)) === staged) writeIllustrations(message, previous);
        if (chat()[mesId] === message) renderIllustrations();
        api.toast('error', 'The illustration could not be removed. Try again.');
        return false;
    }
    return true;
}

function figureFor(mesId, item) {
    const figure = h('figure', 'sbstory-illustration', '', {
        'data-sbstory-illustration': 'image',
        'data-sbstory-illustration-key': [item.at, item.url].join(' '),
        'data-i18n-ignore': true,
    });
    const image = h('img', 'sbstory-illustration-image', '', {
        src: item.url,
        alt: item.prompt || 'Passage illustration',
        title: item.prompt || null,
        loading: 'lazy',
        decoding: 'async',
        draggable: 'false',
    });
    image.addEventListener('error', () => figure.classList.add('sbstory-illustration-missing'), { once: true });
    const actions = h('div', 'sbstory-illustration-actions');
    actions.append(iconButton('fa-trash-can', 'Remove illustration', {
        className: 'sbstory-illustration-remove',
        onClick: (event) => {
            event?.stopPropagation?.();
            const owner = figure.closest?.('.mes[mesid]');
            void removeIllustration(owner ? Number(owner.getAttribute('mesid')) : mesId, item.at || item.url);
        },
    }));
    figure.append(image, actions);
    return figure;
}

function pendingFigure() {
    const figure = h('figure', 'sbstory-illustration sbstory-illustration-pending', '', {
        'data-sbstory-illustration': 'pending',
        'data-sbstory-illustration-key': 'pending',
        'aria-busy': 'true',
    });
    const status = h('figcaption', 'sbstory-illustration-status', '', { role: 'status', 'aria-live': 'polite' });
    status.append(h('i', 'fa-solid fa-image sbstory-illustration-spinner', '', { 'aria-hidden': 'true' }));
    status.append(h('span', 'sbstory-illustration-status-label', 'Illustrating the passage...'));
    status.append(button('Stop', { className: 'sbstory-illustration-stop', title: 'Stop making the illustration', onClick: () => stopIllustration() }));
    figure.append(status);
    return figure;
}

/**
 * Places each passage's illustrations above its `.mes_text`, inside `.mes_block`.
 * Safe to call as often as needed: figures already in place are left untouched.
 * Outside Story Mode every figure is taken away.
 */
let renderedStory = false;

export function renderIllustrations(root = chatRoot()) {
    const doc = globalThis.document;
    if (!doc) return;
    const on = storyOn();
    if (!on) {
        if (renderedStory) for (const node of root?.querySelectorAll('[data-sbstory-illustration]') ?? []) node.remove();
        renderedStory = false;
        return;
    }
    renderedStory = true;
    const list = chat();
    const pendingIndex = illustrating && list === illustrating.chat ? list.indexOf(illustrating.message) : -1;
    for (const mes of messageElements(root)) {
        const mesId = Number(mes.getAttribute('mesid'));
        const block = mes.querySelector('.mes_block');
        const text = block?.querySelector('.mes_text');
        const existing = block ? directChildren(block, 'data-sbstory-illustration') : [];
        // Strays (from an older layout or a moved node) never stay anywhere else in the passage.
        for (const stray of mes.querySelectorAll('[data-sbstory-illustration]')) {
            if (!existing.includes(stray)) stray.remove();
        }
        const message = list[mesId];
        const wanted = on && text && text.parentElement === block && isManuscriptBlock(message) ? getIllustrations(message) : [];
        const keys = wanted.map((item) => [item.at, item.url].join(' '));
        if (on && mesId === pendingIndex && text) keys.push('pending');
        // Figures come first, then the Read Aloud bar when there is one, then the prose.
        const bar = block ? directChildren(block, 'data-sbstory-reading-bar')[0] : null;
        const anchor = bar && bar.nextElementSibling === text ? bar : text;
        const current = existing.map((node) => node.getAttribute('data-sbstory-illustration-key'));
        const inPlace = existing.every((node, i) => node.nextElementSibling === (existing[i + 1] ?? anchor));
        if (current.join('\n') === keys.join('\n') && inPlace) continue;
        existing.forEach((node) => node.remove());
        if (!keys.length) continue;
        for (const item of wanted) block.insertBefore(figureFor(mesId, item), anchor);
        if (keys.at(-1) === 'pending') block.insertBefore(pendingFigure(), anchor);
    }
}

// ---------------------------------------------------------------- lifecycle

let mounted = null;

/** Starts listening for chat changes, re-renders and Story Mode switching. Safe to call again. */
export function mountMedia() {
    if (mounted) return;
    const context = api.ctx();
    const events = context.eventTypes ?? {};
    const subscriptions = [];
    const on = (name, handler) => {
        const type = events[name];
        if (!type || typeof context.eventSource?.on !== 'function') return;
        context.eventSource.on(type, handler);
        subscriptions.push([type, handler]);
    };
    // Every handler returns at once: nothing here waits on the voice or the image, so Send is never held.
    on('CHAT_CHANGED', () => {
        stopReadAloud();
        stopIllustration();
        scheduleRender();
    });
    on('MESSAGE_DELETED', () => {
        if (reading && readingIndex() === null) stopReadAloud();
        scheduleRender();
    });
    for (const name of ['MESSAGE_UPDATED', 'MESSAGE_SWIPED', 'MESSAGE_EDITED', 'MORE_MESSAGES_LOADED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED']) {
        on(name, scheduleRender);
    }
    // Another narration (the message bullhorn, Conversation) took the voice over.
    on('TTS_JOB_STARTED', (payload) => {
        if (reading?.state === 'playing' && payload?.messageId !== null && payload?.messageId !== undefined) finishReading(reading);
    });
    const observers = [];
    if (typeof globalThis.MutationObserver === 'function') {
        const chatNode = chatRoot();
        if (chatNode) {
            // Direct children only: a rebuilt passage needs its figures back, but our own figures never retrigger this.
            const chatObserver = new MutationObserver(scheduleRender);
            chatObserver.observe(chatNode, { childList: true });
            observers.push(chatObserver);
        }
        let wasOn = storyOn();
        const bodyObserver = new MutationObserver(() => {
            const nowOn = storyOn();
            if (nowOn === wasOn) return;
            wasOn = nowOn;
            if (!nowOn) {
                stopReadAloud();
                stopIllustration();
                renderIllustrations();
            }
            scheduleRender();
        });
        if (globalThis.document?.body) {
            bodyObserver.observe(globalThis.document.body, { attributes: true, attributeFilter: ['class'] });
            observers.push(bodyObserver);
        }
    }
    mounted = { subscriptions, observers, context };
    scheduleRender();
}

/** Stops listening, stops any reading or illustration, and takes every figure and marker off the page. */
export function unmountMedia() {
    const state = mounted;
    mounted = null;
    if (state) {
        for (const [type, handler] of state.subscriptions) {
            try {
                state.context.eventSource?.removeListener?.(type, handler);
            } catch (error) {
                console.debug('[Story Mode] Could not remove a media listener.', error);
            }
        }
        state.observers.forEach((observer) => observer.disconnect());
    }
    stopReadAloud();
    stopIllustration();
    if (renderFrame > 0 && typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(renderFrame);
    renderFrame = 0;
    const doc = globalThis.document;
    if (!doc) return;
    for (const node of doc.querySelectorAll('[data-sbstory-illustration], [data-sbstory-reading-bar]')) node.remove();
    for (const node of doc.querySelectorAll('[data-sbstory-reading]')) node.removeAttribute('data-sbstory-reading');
}
