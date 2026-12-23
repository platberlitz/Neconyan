/**
 * Story Studio Workshop: a brainstorming panel beside the manuscript.
 *
 * Miso, Taro and Nori (one at a time or together in a Writers' Room) read the
 * manuscript through the Scratchpad Story Studio backend, stream their notes
 * live, and hand results back to the Scene Beat draft or to a revision preview.
 *
 * The module never switches the active character or chat: replies come from the
 * Scratchpad `/api/scratchpad/send` route with `storyStudio: true`.
 *
 * Nothing at module level touches `document` or `window`, so the pure helpers
 * load under Node.
 */
import { captureSource, sourceIsCurrent } from './state-contract.js';
import { button, h, styleUrl } from './dom.js';
import { ROLE_WORKSHOP } from './routing.js';
import * as api from '../../../../scratchpad/api.js';
import { MAX_MANUSCRIPT_BYTES, applyStoryStudioRevisions, parseStoryStudioRevisions } from '../../../../scratchpad/story-studio.js';
import { getAssistantGender, getAssistantIconSrc } from '../../../../neconyan-assistant-art.js';
import { createCharacterChat, setCharacterChatOpener } from './character-chat.js';

const PANEL_ID = 'sbstory-inspector-workshop';
const STYLE_ID = 'sbstory-workshop-style';
const THREAD_PREFIX = 'Workshop: ';
const ROOM_MARKER_PREFIX = 'Writers\' Room, note ';
const REVISION_FENCE = 'story-studio-revision';
const BEAT_TEXT_MAX = 600;
const MAX_INPUT_BYTES = 60 * 1024;
const NOTE_QUOTE_BYTES = 12 * 1024;
const MAX_PROMPT_BYTES = 16 * 1024;
const SELECTION_QUOTE_BYTES = 8 * 1024;
const ACK_ATTEMPTS = 4;
const RECOVERY_DELAYS = [2000, 5000, 10000];
const WATCH_TIMEOUT_MS = 15 * 60 * 1000;
export const MANUSCRIPT_BUDGET_BYTES = Math.floor(MAX_MANUSCRIPT_BYTES * 0.9);

export const WORKSHOP_PERSONAS = Object.freeze([
    Object.freeze({ id: 'miso', name: 'Miso', role: 'warm story coach and guide for pacing and structure' }),
    Object.freeze({ id: 'taro', name: 'Taro', role: 'practical, dry-humoured troubleshooter for plot logic and continuity' }),
    Object.freeze({ id: 'nori', name: 'Nori', role: 'sharp creative writing partner for dialogue, drama and line editing' }),
]);
export const ROOM_ORDER = Object.freeze(['miso', 'taro', 'nori']);
export const WORKSHOP_MODES = Object.freeze([
    ...WORKSHOP_PERSONAS,
    Object.freeze({ id: 'room', name: 'Writers\' Room', role: 'Miso, Taro and Nori answer the same brainstorm one after another, each reading the notes before' }),
]);

export const WORKSHOP_CHIPS = Object.freeze([
    Object.freeze({ id: 'twists', label: 'Plot twists', prompt: 'Suggest four plot twists that would surprise a reader without breaking what the story has already established.' }),
    Object.freeze({ id: 'beats', label: 'Next scene beats', prompt: 'Draft the next scene as a list of scene beats, one beat per line, each one or two sentences, in the order they should be written.' }),
    Object.freeze({ id: 'motivation', label: 'Character motivation', prompt: 'Look at the characters in the latest scene and explain what each of them wants right now, what they believe, and where their motivation is unclear or inconsistent.' }),
    Object.freeze({ id: 'continuity', label: 'Continuity check', prompt: 'Check the story so far for continuity problems: names, timeline, places, objects, promises to the reader and anything that contradicts an earlier scene. Quote the lines you rely on.' }),
    Object.freeze({ id: 'dialogue', label: 'Dialogue punch-up', prompt: 'Pick the weakest lines of dialogue in the latest scene and rewrite them so each character sounds distinct and every line does work.' }),
    Object.freeze({ id: 'selection', label: 'Ask about selection', selection: true, prompt: 'Give me notes on the selected passage and suggest stronger wording.' }),
]);

// ---------------------------------------------------------------------------
// Bytes
// ---------------------------------------------------------------------------

function isHighSurrogate(code) {
    return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
    return code >= 0xdc00 && code <= 0xdfff;
}

/** UTF-8 byte length of a string, counted without allocating; a lone surrogate counts as three bytes, as TextEncoder writes it. */
export function byteLength(text) {
    const source = String(text ?? '');
    let total = 0;
    for (let index = 0; index < source.length; index += 1) {
        const code = source.charCodeAt(index);
        if (code < 0x80) total += 1;
        else if (code < 0x800) total += 2;
        else if (isHighSurrogate(code) && isLowSurrogate(source.charCodeAt(index + 1))) {
            total += 4;
            index += 1;
        } else total += 3;
    }
    return total;
}

/** Cuts a string to a UTF-8 byte budget without splitting a surrogate pair. `keep: 'end'` keeps the tail instead of the head. */
export function clipBytes(text, maxBytes, keep = 'start') {
    const source = String(text ?? '');
    if (maxBytes <= 0) return '';
    if (byteLength(source) <= maxBytes) return source;
    if (keep === 'end') {
        let total = 0;
        let start = source.length;
        for (let index = source.length - 1; index >= 0; index -= 1) {
            const code = source.charCodeAt(index);
            let size = code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
            if (isLowSurrogate(code) && index > 0 && isHighSurrogate(source.charCodeAt(index - 1))) {
                size = 4;
                index -= 1;
            }
            if (total + size > maxBytes) break;
            total += size;
            start = index;
        }
        return source.slice(start);
    }
    let total = 0;
    let end = 0;
    for (let index = 0; index < source.length; index += 1) {
        const code = source.charCodeAt(index);
        let size = code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
        if (isHighSurrogate(code) && isLowSurrogate(source.charCodeAt(index + 1))) {
            size = 4;
            index += 1;
        }
        if (total + size > maxBytes) break;
        total += size;
        end = index + 1;
    }
    return source.slice(0, end);
}

// ---------------------------------------------------------------------------
// Manuscript context
// ---------------------------------------------------------------------------

const PLANNING_SECTIONS = Object.freeze([
    Object.freeze({ key: 'outline', header: '[Chapter and scene outline]', cap: 96 * 1024 }),
    Object.freeze({ key: 'beats', header: '[Scene beats to write next]', cap: 64 * 1024 }),
    Object.freeze({ key: 'rules', header: '[Story rules]', cap: 32 * 1024 }),
    Object.freeze({ key: 'direction', header: '[Direction for the next passage]', cap: 16 * 1024 }),
    Object.freeze({ key: 'note', header: '[Author\'s Note]', cap: 32 * 1024 }),
    Object.freeze({ key: 'codex', header: '[Active Codex entries]', cap: 48 * 1024 }),
    Object.freeze({ key: 'memory', header: '[Mewmory: what the story remembers]', cap: 32 * 1024 }),
]);

function textOf(value) {
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('\n\n');
    return '';
}

function firstText(...values) {
    for (const value of values) {
        const text = textOf(value);
        if (text) return text;
    }
    return '';
}

function entryTitle(entry) {
    if (typeof entry === 'string') return entry.trim();
    if (!entry || typeof entry !== 'object') return '';
    return String(entry.title ?? entry.name ?? entry.id ?? '').trim();
}

function outlineFromEntries(entries) {
    const items = entries
        .map(entry => ({ title: entryTitle(entry), kind: entry?.kind, id: entry?.id, parent: entry?.parent }))
        .filter(item => item.title);
    const ids = new Set(items.map(item => item.id).filter(id => id !== undefined && id !== null));
    const children = new Map();
    const roots = [];
    for (const item of items) {
        const parent = items.find(candidate => candidate.id === item.parent && candidate !== item);
        if (parent && ids.has(item.parent)) {
            if (!children.has(item.parent)) children.set(item.parent, []);
            children.get(item.parent).push(item);
        } else roots.push(item);
    }
    const lines = [];
    const walk = (item, depth) => {
        const label = item.kind === 'chapter' ? 'Chapter' : item.kind === 'scene' ? 'Scene' : '';
        lines.push(`${'  '.repeat(depth)}${label ? `${label}: ` : ''}${item.title}`);
        for (const child of children.get(item.id) ?? []) walk(child, depth + 1);
    };
    for (const root of roots) walk(root, 0);
    return lines.join('\n');
}

/** Prints a chapter and scene outline as plain text: a string passes through, binder entries print indented under their parent. */
export function formatOutline(outline) {
    if (!outline) return '';
    if (typeof outline === 'string') return outline.trim();
    if (Array.isArray(outline)) return outlineFromEntries(outline);
    if (typeof outline !== 'object') return '';
    if (Array.isArray(outline.entries)) return outlineFromEntries(outline.entries);
    const lines = [];
    for (const chapter of Array.isArray(outline.chapters) ? outline.chapters : []) {
        lines.push(`Chapter: ${entryTitle(chapter?.entry ?? chapter)}`);
        for (const scene of Array.isArray(chapter?.scenes) ? chapter.scenes : []) {
            lines.push(`  Scene: ${entryTitle(scene?.entry ?? scene)}`);
        }
    }
    for (const loose of Array.isArray(outline.loose) ? outline.loose : []) lines.push(`Scene: ${entryTitle(loose?.entry ?? loose)}`);
    return lines.filter(line => !/:\s*$/.test(line)).join('\n');
}

const QUEUED_STATUSES = new Set(['', 'pending', 'queued', 'active']);

/** Prints the beats still to write as `- text` lines; written and archived beats are left out. */
export function formatBeats(beats) {
    if (!beats) return '';
    const list = Array.isArray(beats) ? beats : String(beats).split('\n').map(line => line.trim()).filter(Boolean);
    return list
        .map(beat => typeof beat === 'string' ? { text: beat } : beat)
        .filter(beat => beat && typeof beat.text === 'string' && beat.text.trim() && QUEUED_STATUSES.has(String(beat.status ?? '').toLowerCase()))
        .map(beat => `- ${beat.text.trim()}`)
        .join('\n');
}

/** Accepts the loose shapes a host may use for its manuscript context and returns plain-text parts. */
export function normaliseManuscriptParts(context) {
    if (typeof context === 'string') return { prose: context, outline: '', beats: '', rules: '', direction: '', note: '', codex: '', memory: '' };
    const source = context && typeof context === 'object' ? context : {};
    return {
        prose: firstText(source.prose, source.text, source.manuscript, source.body),
        outline: formatOutline(source.outline ?? source.chapterOutline),
        beats: formatBeats(source.beats),
        rules: firstText(source.rules, source.storyRules, source.instruction),
        direction: firstText(source.direction, source.storyDirection),
        note: firstText(source.authorsNote, source.authorNote, source.authors_note, source.note),
        codex: firstText(source.codex, source.lore, source.worldInfo),
        memory: firstText(source.memory, source.mewmory),
    };
}

/** Keeps the opening and the ending of a prose text, leaving out the middle behind a marker that says how much went missing. */
function trimMiddle(text, budgetBytes) {
    if (budgetBytes <= 0) return '';
    const headBudget = Math.floor(budgetBytes * 0.2);
    let tail = clipBytes(text, budgetBytes - headBudget, 'end');
    const paragraphBreak = tail.indexOf('\n\n');
    if (paragraphBreak >= 0 && paragraphBreak < 2048 && paragraphBreak + 2 < tail.length) tail = tail.slice(paragraphBreak + 2);
    const head = clipBytes(text, headBudget);
    const marker = (count) => `\n\n[... ${count} characters in the middle of the manuscript were left out so the rest fits ...]\n\n`;
    const omitted = Math.max(0, text.length - head.length - tail.length);
    const room = budgetBytes - byteLength(head) - byteLength(marker(omitted));
    if (byteLength(tail) > room) tail = clipBytes(tail, room, 'end');
    /* The clipped tail can open halfway through a line; start it at the next whole line instead. */
    const lineStart = tail.indexOf('\n');
    if (byteLength(tail) > room - 64 && lineStart >= 0 && lineStart <= 64) tail = tail.slice(lineStart + 1);
    const count = Math.max(0, text.length - head.length - tail.length);
    /* The count can lose a digit when the tail shrinks, which would leave the marker shorter than the room held for it; that is harmless, the text still fits. */
    return `${head}${marker(count)}${tail}`;
}

/**
 * Fits the manuscript parts under a UTF-8 byte budget. The prose keeps its
 * opening and ending; the planning sections (outline, beats, rules, direction,
 * Author's Note) shrink only when the budget is small. Returns the text, whether
 * anything was cut and how many bytes went missing.
 */
export function fitStoryManuscript(context, budgetBytes = MANUSCRIPT_BUDGET_BYTES) {
    const parts = normaliseManuscriptParts(context);
    const sections = PLANNING_SECTIONS.map(section => ({ ...section, full: parts[section.key], text: clipBytes(parts[section.key], section.cap) }));
    const planningTotal = sections.reduce((total, section) => total + byteLength(section.text), 0);
    const planningRoom = Math.floor(budgetBytes * 0.25);
    const scale = planningTotal > planningRoom ? planningRoom / planningTotal : 1;
    for (const section of sections) {
        if (scale < 1) section.text = clipBytes(section.full, Math.floor(section.cap * scale));
    }
    const overhead = sections.reduce((total, section) => total + (section.text ? byteLength(section.header) + 3 : 0), 0);
    let prose = parts.prose;
    let truncated = scale < 1 || sections.some(section => section.text.length !== section.full.length);
    let omittedBytes = sections.reduce((total, section) => total + Math.max(0, byteLength(section.full) - byteLength(section.text)), 0);
    const proseBudget = budgetBytes - overhead;
    if (byteLength(prose) > proseBudget) {
        const before = prose;
        prose = trimMiddle(prose, proseBudget);
        truncated = true;
        omittedBytes += Math.max(0, byteLength(before) - byteLength(prose));
    }
    const pieces = prose ? [prose] : [];
    for (const section of sections) {
        if (section.text) pieces.push(`${section.header}\n${section.text}`);
    }
    return { text: pieces.join('\n\n'), truncated, omittedBytes };
}

/** Composes the flowing manuscript the Workshop shares: prose first, then outline, beats, rules, direction and Author's Note. */
export function composeStoryManuscript(context, budgetBytes = MANUSCRIPT_BUDGET_BYTES) {
    return fitStoryManuscript(context, budgetBytes).text;
}

async function readStudioManuscript() {
    try {
        const studio = await import('./api.js');
        const meta = studio.getStoryMeta?.() ?? {};
        const card = studio.getCardConfig?.() ?? {};
        const prose = studio.manuscript?.().text;
        return { prose, outline: meta.outline, beats: meta.beats, rules: [card?.instruction || studio.getSettings?.().rules, studio.getStoryRules?.()].filter(Boolean).join('\n\n') };
    } catch (error) {
        console.warn('[Story Mode] Workshop could not read the manuscript', error);
        return null;
    }
}

/**
 * Reads the manuscript through `deps.getManuscriptContext()` (sync or async)
 * and fits it under the sharing budget. Without a host reader, or when that
 * reader gives nothing, the Story Mode reader supplies prose, outline, beats
 * and rules. Returns the fitted text, whether anything was cut and how many
 * UTF-8 bytes went missing.
 */
export async function resolveStoryManuscript(deps = {}) {
    const reader = deps?.getManuscriptContext;
    let context;
    if (typeof reader === 'function') {
        try {
            context = await reader();
        } catch (error) {
            console.warn('[Story Mode] Workshop manuscript context failed', error);
            context = undefined;
        }
    }
    if (context === undefined || context === null || context === '') context = await readStudioManuscript();
    return fitStoryManuscript(context ?? '');
}

/**
 * Builds the flowing manuscript string for a Workshop send. The host may
 * describe the manuscript through `deps.getManuscriptContext()`; without it
 * the Story Mode reader supplies prose, outline, beats and rules.
 */
export async function buildStoryManuscriptContext(deps = {}) {
    return (await resolveStoryManuscript(deps)).text;
}

// ---------------------------------------------------------------------------
// Threads, speakers and requests
// ---------------------------------------------------------------------------

/** Accepts a connection profile id, `{ profileId }`, `{ id }` or `{ kind: 'profile', profileId }`; anything else means no override. */
export function normaliseConnectionOverride(value) {
    if (!value) return null;
    if (typeof value === 'string') {
        const profileId = value.trim();
        return profileId ? { kind: 'profile', profileId } : null;
    }
    if (typeof value !== 'object') return null;
    if (value.kind && value.kind !== 'profile') return null;
    const profileId = String(value.profileId ?? value.id ?? '').trim();
    return profileId ? { kind: 'profile', profileId } : null;
}

export function normaliseWorkshopMode(value) {
    return WORKSHOP_MODES.some(mode => mode.id === value) ? value : 'miso';
}

export function personaName(persona) {
    const known = WORKSHOP_PERSONAS.find(item => item.id === persona);
    if (known) return known.name;
    return persona ? `${String(persona).charAt(0).toUpperCase()}${String(persona).slice(1)}` : 'Assistant';
}

export function planRoomTurn(mode) {
    return normaliseWorkshopMode(mode) === 'room' ? [...ROOM_ORDER] : [normaliseWorkshopMode(mode)];
}

/** Names a Workshop thread for the Scratchpad session list; later threads of the same kind get `[2]`, `[3]` and so on. */
export function workshopThreadName(mode, existing = []) {
    const label = WORKSHOP_MODES.find(item => item.id === normaliseWorkshopMode(mode))?.name ?? 'Miso';
    const base = `${THREAD_PREFIX}${label}`;
    const names = (Array.isArray(existing) ? existing : []).filter(name => typeof name === 'string');
    if (!names.some(name => name === base || name.startsWith(`${base} [`))) return base;
    let count = 2;
    while (names.includes(`${base} [${count}]`)) count += 1;
    return `${base} [${count}]`;
}

/** A Scratchpad session belongs to the Workshop when it is named for it or already holds a Story Studio reply. */
export function isWorkshopThread(session) {
    if (!session || typeof session !== 'object') return false;
    if (typeof session.name === 'string' && session.name.startsWith(THREAD_PREFIX)) return true;
    return Array.isArray(session.messages) && session.messages.some(message => message?.storyStudio === true);
}

/** The connection a speaker uses for a reply: the Workshop override, else the session's per-assistant or shared connection. */
export function effectiveConnection(session, persona, override = null) {
    if (override) return override;
    const settings = session?.settings ?? {};
    return settings.assistantConnections?.[persona] ?? settings.connection ?? { kind: 'current' };
}

/** The connection override for one speaker: its own profile when one is assigned, else the shared Workshop override. */
export function speakerConnection(override = null, profileId = null) {
    return normaliseConnectionOverride(profileId) ?? override ?? null;
}

/** The session changes needed before `persona` can answer alone: its speaker, no round table, and the Workshop connection when one is set. */
export function planSpeakerChanges(session, persona) {
    const changes = {};
    if (session && session.assistant !== persona) changes.assistant = persona;
    const settings = session?.settings ?? {};
    if (settings.roundTable === true || settings.randomReply === true) changes.settings = { roundTable: false, randomReply: false };
    return Object.keys(changes).length ? changes : null;
}

/** The `/api/scratchpad/send` body for a Workshop reply. Nothing in it depends on earlier attempts. */
export function buildWorkshopRequest({ source, sessionId, text, manuscript, names = {}, genders = {}, acknowledgement = null, submissionKey, studioSpeaker }) {
    const request = {
        submissionKey,
        source,
        sessionId,
        text,
        storyStudio: true,
        ...(studioSpeaker ? { studioSpeaker } : {}),
        manuscript,
        context: '',
        help: '',
        capabilities: {},
        names: { user: names?.user || 'User', character: names?.character || '' },
        genders: {
            miso: genders?.miso || 'neutral',
            taro: genders?.taro || 'neutral',
            nori: genders?.nori || 'neutral',
        },
    };
    if (acknowledgement) request.acknowledgement = acknowledgement;
    return request;
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

/** The text sent for a brainstorm: the chip's prompt or the user's own words, with the selected passage quoted when the chip asks about it. */
export function buildWorkshopPrompt({ text = '', chip, selection } = {}) {
    let prompt = typeof text === 'string' ? text.trim() : '';
    const known = WORKSHOP_CHIPS.find(item => item.id === chip || item === chip);
    if (!prompt && known) prompt = known.prompt;
    if (!prompt && typeof chip === 'string') prompt = chip.trim();
    if (!prompt) return '';
    const quoted = typeof selection === 'string' ? clipBytes(selection.trim(), SELECTION_QUOTE_BYTES) : '';
    if (quoted) prompt = `[Selected passage from the manuscript]\n${quoted}\n[/Selected passage]\n\n${prompt}`;
    return clipBytes(prompt, MAX_PROMPT_BYTES);
}

const ROOM_STEP_PATTERN = /^Writers' Room, note (\d+) of (\d+) \(([^)\n]{1,60})\)\./;
const ROOM_CLOSING = 'Say where you agree or disagree with the earlier notes, then add what they missed. Do not repeat their points.';

/**
 * The text for one Writers' Room step. The first speaker gets the brainstorm
 * itself; each later speaker gets a marked continuation that quotes the notes
 * already written, so they react to each other like a real writers' room.
 */
export function buildRoomStep({ prompt, index = 0, total = ROOM_ORDER.length, name = '', notes = [] } = {}) {
    const request = typeof prompt === 'string' ? prompt : '';
    if (!index) return request;
    const earlier = (Array.isArray(notes) ? notes : [])
        .map(note => typeof note === 'string' ? { name: '', text: note } : note)
        .filter(note => note && typeof note.text === 'string' && note.text.trim())
        .map(note => ({ name: typeof note.name === 'string' ? note.name.trim() : '', text: note.text.trim() }));
    const after = earlier.map(note => note.name || 'the earlier speaker').join(', ');
    const lines = [
        `${ROOM_MARKER_PREFIX}${index + 1} of ${total} (${name}). This continues the brainstorm above: answer the same request again, in your own voice${after ? `, after ${after}` : ''}.`,
        '',
        request,
    ];
    const fixed = byteLength(lines.join('\n')) + byteLength(ROOM_CLOSING) + 96;
    const each = Math.min(NOTE_QUOTE_BYTES, Math.max(0, Math.floor((MAX_INPUT_BYTES - fixed) / Math.max(1, earlier.length))));
    for (const note of earlier) {
        lines.push('', `Earlier note from ${note.name || 'an earlier speaker'} in this round:`, clipBytes(note.text, each), '');
    }
    lines.push(ROOM_CLOSING);
    return clipBytes(lines.join('\n'), MAX_INPUT_BYTES);
}

/** Reads a Writers' Room continuation marker back: `{ index, total, name }` or null. */
export function roomStepInfo(text) {
    if (typeof text !== 'string' || !text.startsWith(ROOM_MARKER_PREFIX)) return null;
    const match = ROOM_STEP_PATTERN.exec(text);
    if (!match) return null;
    return { index: Number(match[1]) - 1, total: Number(match[2]), name: match[3] };
}

// ---------------------------------------------------------------------------
// Thread folding
// ---------------------------------------------------------------------------

function noteBlock(message, live) {
    const isLive = Boolean(live) && message.state === 'pending' && message.jobId === live.jobId;
    const saved = typeof message.text === 'string' ? message.text : '';
    const previewText = isLive && typeof live.text === 'string' && live.text.length > saved.length ? live.text : saved;
    return {
        kind: 'note',
        id: message.id,
        persona: message.assistant,
        name: message.assistantName || personaName(message.assistant),
        text: previewText,
        state: message.state ?? 'done',
        error: message.error,
        jobId: message.jobId,
        chip: message.chip,
        live: isLive,
        stage: isLive ? live.stage : '',
    };
}

/**
 * Folds a thread's messages into what the panel shows: user prompts, assistant
 * notes, and one block per Writers' Room turn (a prompt, its marked
 * continuations and the notes that answered them). `live` marks the message
 * that is streaming, and adds a note of its own when the server has not
 * accepted the reply yet. `chips` maps a prompt to the quick chip that wrote it.
 */
export function foldThread(messages, { live = null, chips = new Map() } = {}) {
    const list = (Array.isArray(messages) ? messages : []).filter(message => message && typeof message === 'object');
    const blocks = [];
    let chip = '';
    let index = 0;
    while (index < list.length) {
        const message = list[index];
        const marker = message.role === 'user' ? roomStepInfo(message.text) : null;
        if (message.role === 'user' && !marker) {
            chip = chips.get(message.text) ?? '';
            let end = index + 1;
            let markers = 0;
            let notes = 0;
            while (end < list.length && (list[end].role === 'assistant' || roomStepInfo(list[end].text))) {
                if (list[end].role === 'assistant') notes += 1;
                else markers += 1;
                end += 1;
            }
            if (markers && notes >= 2) {
                const turnNotes = list.slice(index + 1, end)
                    .filter(item => item.role === 'assistant')
                    .map(item => ({ ...item, chip }));
                blocks.push({ kind: 'turn', id: `turn:${message.id}`, prompt: message.text, chip, notes: turnNotes.map(item => noteBlock(item, live)) });
                index = end;
                continue;
            }
            blocks.push({ kind: 'user', id: message.id, text: message.text, chip });
            index += 1;
            continue;
        }
        if (message.role === 'user') {
            blocks.push({ kind: 'user', id: message.id, text: message.text, chip: '', marker: true, name: marker?.name ?? '' });
            index += 1;
            continue;
        }
        if (message.role === 'assistant') {
            blocks.push(noteBlock({ ...message, chip }, live));
            index += 1;
            continue;
        }
        index += 1;
    }
    if (live && live.jobId && typeof live.text === 'string' && live.text.trim() && !list.some(message => message.state === 'pending' && message.jobId === live.jobId)) {
        blocks.push({ kind: 'note', id: `live:${live.jobId}`, persona: live.persona, name: live.name || personaName(live.persona), text: live.text, state: 'pending', live: true, stage: live.stage, jobId: live.jobId, chip });
    }
    return blocks;
}

/** Maps a saved reply message and a watch result to the outcome the send loop acts on. */
export function resolveReplyOutcome(message, watchState = '') {
    if (message && message.state !== 'pending') {
        if (message.state === 'done') return 'done';
        if (message.state === 'failed') return watchState === 'cancelled' || message.error === 'Stopped.' ? 'cancelled' : 'failed';
        return 'failed';
    }
    if (watchState === 'cancelled') return 'cancelled';
    if (watchState === 'completed' || watchState === 'done') return 'pending';
    return 'unknown';
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

const FENCE_PATTERN = /^\s*```[ \t]*([^\s`]*)[^\n]*$/;
const FENCE_CLOSE = /^\s*```[ \t]*$/;
const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const BOLD_TITLE_PATTERN = /^\s*\*\*([^*\n]+)\*\*\s*$/;
const HR_PATTERN = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_PATTERN = /^\s*>/;
const LIST_PATTERN = /^\s*(?:([-*+])|(\d{1,3})[.)])\s+(.*)$/;

/**
 * Splits assistant markdown into plain blocks: `paragraph`, `heading`, `list`,
 * `quote`, `hr` and `code`. A fence left open by a streaming reply is emitted
 * with `open: true` so the panel can show the partial code.
 */
export function markdownToBlocks(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let paragraph = [];
    const flush = () => {
        if (paragraph.length) {
            blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
            paragraph = [];
        }
    };
    let index = 0;
    while (index < lines.length) {
        const line = lines[index];
        const fence = FENCE_PATTERN.exec(line);
        if (fence) {
            flush();
            const codeLines = [];
            let closed = false;
            index += 1;
            while (index < lines.length) {
                if (FENCE_CLOSE.test(lines[index])) {
                    closed = true;
                    index += 1;
                    break;
                }
                codeLines.push(lines[index]);
                index += 1;
            }
            blocks.push({ kind: 'code', lang: fence[1].toLowerCase(), code: codeLines.join('\n'), open: !closed });
            continue;
        }
        const heading = HEADING_PATTERN.exec(line);
        if (heading) {
            flush();
            blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].trim() });
            index += 1;
            continue;
        }
        const title = BOLD_TITLE_PATTERN.exec(line);
        if (title) {
            flush();
            blocks.push({ kind: 'heading', level: 3, text: title[1].trim() });
            index += 1;
            continue;
        }
        if (HR_PATTERN.test(line)) {
            flush();
            blocks.push({ kind: 'hr' });
            index += 1;
            continue;
        }
        if (QUOTE_PATTERN.test(line)) {
            flush();
            const quoted = [];
            while (index < lines.length && QUOTE_PATTERN.test(lines[index])) {
                quoted.push(lines[index].replace(/^\s*>\s?/, ''));
                index += 1;
            }
            blocks.push({ kind: 'quote', text: quoted.join('\n') });
            continue;
        }
        const item = LIST_PATTERN.exec(line);
        if (item) {
            flush();
            const items = [item[3].trim()];
            index += 1;
            while (index < lines.length) {
                const next = LIST_PATTERN.exec(lines[index]);
                if (next) {
                    items.push(next[3].trim());
                    index += 1;
                    continue;
                }
                if (/^\s{2,}\S/.test(lines[index]) && !FENCE_PATTERN.test(lines[index]) && !HEADING_PATTERN.test(lines[index])) {
                    items[items.length - 1] += `\n${lines[index].trim()}`;
                    index += 1;
                    continue;
                }
                break;
            }
            blocks.push({ kind: 'list', ordered: item[2] !== undefined, items });
            continue;
        }
        if (!line.trim()) {
            flush();
            index += 1;
            continue;
        }
        paragraph.push(line.trimEnd());
        index += 1;
    }
    flush();
    return blocks;
}

const BARE_LINK = /^https?:\/\/[^\s<>()[\]'"`]+/;
const NAMED_LINK = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/;

/**
 * Splits inline markdown into text segments marked `code`, `bold`, `italic`,
 * `strike` or carrying an http(s) `href`. Single underscores are left alone so
 * names like `snake_case` stay intact.
 */
export function parseInline(text) {
    const source = String(text ?? '');
    const segments = [];
    let buffer = '';
    const flush = () => {
        if (buffer) {
            segments.push({ text: buffer });
            buffer = '';
        }
    };
    let index = 0;
    while (index < source.length) {
        const char = source[index];
        if (char === '\\' && index + 1 < source.length && /[\\`*_~[\]]/.test(source[index + 1])) {
            buffer += source[index + 1];
            index += 2;
            continue;
        }
        if (char === '`') {
            const run = source.slice(index).match(/^`+/)[0];
            const close = source.indexOf(run, index + run.length);
            if (close > 0 && !source.slice(index + run.length, close).includes('\n')) {
                flush();
                segments.push({ text: source.slice(index + run.length, close), code: true });
                index = close + run.length;
                continue;
            }
        }
        if (char === '*' || char === '_' || char === '~') {
            const double = source.startsWith(char + char, index);
            const marker = double ? char + char : char;
            if (char === '_' && !double) {
                buffer += char;
                index += 1;
                continue;
            }
            const start = index + marker.length;
            if (!/\s/.test(source[start] ?? ' ')) {
                let close = source.indexOf(marker, start);
                while (close > start && char !== '~' && source[close - 1] === char) close = source.indexOf(marker, close + 1);
                const body = close > start ? source.slice(start, close) : '';
                if (close > start && !/\s/.test(body[body.length - 1]) && !body.includes('\n') && (char === '~' || !body.includes(char + char))) {
                    flush();
                    if (char === '~') segments.push({ text: body, strike: true });
                    else if (double) segments.push({ text: body, bold: true });
                    else segments.push({ text: body, italic: true });
                    index = close + marker.length;
                    continue;
                }
            }
        }
        if (char === '[') {
            const link = NAMED_LINK.exec(source.slice(index));
            if (link) {
                flush();
                segments.push({ text: link[1], href: link[2] });
                index += link[0].length;
                continue;
            }
        }
        if ((char === 'h' || char === 'H') && /^(?:https?:\/\/)/i.test(source.slice(index, index + 8))) {
            const link = BARE_LINK.exec(source.slice(index));
            if (link) {
                let url = link[0];
                while (/[.,;:!?)]$/.test(url)) url = url.slice(0, -1);
                flush();
                segments.push({ text: url, href: url });
                index += url.length;
                continue;
            }
        }
        buffer += char;
        index += 1;
    }
    flush();
    return segments;
}

/** The plain text behind inline markdown. */
export function stripInline(text) {
    return parseInline(text).map(segment => segment.text).join('');
}

// ---------------------------------------------------------------------------
// Handoffs
// ---------------------------------------------------------------------------

const BEAT_LANGS = new Set(['beats', 'scene-beats', 'story-beats', 'beat']);
const BEAT_HEADING = /\bbeats?\b/i;

function stripBullet(line) {
    return String(line ?? '').replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/, '').trim();
}

/** Brings a beat to the 600-character cap the Scene Beat draft accepts, cutting at a sentence end when it can. */
export function fitBeat(text) {
    let flat = String(text ?? '').replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').trim();
    if (flat.length > BEAT_TEXT_MAX) {
        const room = flat.slice(0, BEAT_TEXT_MAX);
        const sentence = Math.max(room.lastIndexOf('. '), room.lastIndexOf('! '), room.lastIndexOf('? '));
        flat = sentence > BEAT_TEXT_MAX * 0.5 ? room.slice(0, sentence + 1) : `${room.slice(0, BEAT_TEXT_MAX - 3).trimEnd()}...`;
    }
    return { text: flat };
}

/**
 * Reads scene beats out of a reply: a fenced block tagged `beats`, a list under
 * a heading or paragraph about beats, or (when `anyList` is set because the
 * brainstorm asked for beats) the first list in the reply.
 */
export function extractWorkshopBeats(text, { anyList = false } = {}) {
    const blocks = markdownToBlocks(text);
    const fenced = [];
    const headed = [];
    let firstList = null;
    for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index];
        if (block.kind === 'code' && !block.open && BEAT_LANGS.has(block.lang)) {
            fenced.push(...block.code.split('\n').map(stripBullet).filter(Boolean));
            continue;
        }
        if (block.kind !== 'list') continue;
        firstList ??= block.items;
        const before = blocks[index - 1];
        const beforeThat = blocks[index - 2];
        const introduced = (before && (
            (before.kind === 'heading' && BEAT_HEADING.test(before.text))
            || (before.kind === 'paragraph' && BEAT_HEADING.test(stripInline(before.text)))
            || (before.kind === 'paragraph' && beforeThat?.kind === 'heading' && BEAT_HEADING.test(beforeThat.text))
        ));
        if (introduced) headed.push(...block.items);
    }
    const source = fenced.length ? fenced : headed.length ? headed : anyList && firstList ? firstList : [];
    return source.map(item => fitBeat(stripInline(item))).filter(item => item.text);
}

/** Everything in a reply that can be handed to the manuscript: scene beats and valid revision blocks. */
export function workshopHandoffs(text, { anyList = false } = {}) {
    return {
        beats: extractWorkshopBeats(text, { anyList }),
        revisions: parseStoryStudioRevisions(String(text ?? '')).filter(item => !item.error),
    };
}

/** Runs revisions against a manuscript for the preview: the resulting text, one result per revision and the revisions that apply. */
export function revisionPreview(manuscript, revisions) {
    const list = (Array.isArray(revisions) ? revisions : []).filter(item => item && !item.error);
    const outcome = applyStoryStudioRevisions(String(manuscript ?? ''), list);
    return { text: outcome.text, results: outcome.results, applicable: list.filter((item, position) => outcome.results[position]?.applied) };
}

/** A single-line excerpt with collapsed whitespace. */
export function excerpt(text, max = 160) {
    const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (flat.length <= max) return flat;
    return `${flat.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
}

export const WORKSHOP_VIEWS = Object.freeze([
    Object.freeze({ id: 'editorial', label: 'Editorial' }),
    Object.freeze({ id: 'character', label: 'Character Chat' }),
]);

const HANDOFF_NOTE_CHARS = 2000;
const HANDOFF_CODEX_CHARS = 4000;

/** A Workshop note as plain text for the Codex or the Author's Note: no fenced blocks, no Markdown markers. */
export function plainNoteText(text, max = HANDOFF_CODEX_CHARS) {
    const lines = String(text ?? '')
        .replace(/```[\s\S]*?(?:```|$)/g, '')
        .split('\n')
        .map(line => stripInline(line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '- ')).trimEnd());
    const joined = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return joined.length > max ? `${joined.slice(0, max - 3).trimEnd()}...` : joined;
}

/** The note text handed to the Author's Note, bounded to a size the note can carry. */
export function noteHandoffText(text) {
    return plainNoteText(text, HANDOFF_NOTE_CHARS);
}

/** A Codex entry drafted from a Workshop idea: a short title, its keys and the idea as content. */
export function codexIdea(text) {
    const raw = String(text ?? '');
    const heading = raw.match(/^\s{0,3}#{1,6}\s+(.+)$/m)?.[1] ?? raw.match(/\*\*([^*\n]{2,60})\*\*/)?.[1] ?? '';
    const content = plainNoteText(raw);
    const fallback = content.split(/(?<=[.!?])\s|\n/)[0] ?? '';
    let title = stripInline(heading || fallback).replace(/[:.!?]+$/, '').trim();
    if (title.length > 60) title = `${title.slice(0, 57).trimEnd()}...`;
    if (!title) title = 'Workshop idea';
    const keys = title.length <= 40 && !title.endsWith('...') && title !== 'Workshop idea' ? [title] : [];
    return { title, content, keys };
}

/** The stage of a streaming reply in words for the status line. */
export function stageLabel(stage) {
    switch (stage) {
        case 'generating': return 'Writing';
        case 'searching': return 'Searching';
        case 'reading': return 'Reading';
        case 'summarising': return 'Reading the notes';
        case 'inspecting-source': return 'Checking a source';
        default: return 'Thinking';
    }
}

// ---------------------------------------------------------------------------
// Panel state (kept outside the DOM: the studio re-creates the panel on every mount)
// ---------------------------------------------------------------------------

const state = {
    deps: {},
    ui: null,
    container: null,
    source: null,
    wire: null,
    sessions: [],
    activeSession: null,
    loadedKey: '',
    loading: false,
    reloadAgain: false,
    threads: new Map(),
    modes: new Map(),
    chips: new Map(),
    mode: 'miso',
    draftChip: '',
    busy: false,
    live: null,
    turn: null,
    error: '',
    notice: '',
    preview: null,
    confirmClear: false,
    override: null,
    view: 'editorial',
    undo: null,
    noteHandoff: null,
    assistantProfiles: {},
    profiles: [],
    profilesOpen: false,
    charChat: null,
    stopOpener: null,
    versions: { switcher: 0, personas: 0, thread: 0, chips: 0, messages: 0, handoff: 0, preview: 0, composer: 0, status: 0 },
    painted: {},
    watch: null,
    frame: null,
    unregister: null,
    onGenderChange: null,
};

const REGIONS = ['switcher', 'personas', 'thread', 'chips', 'messages', 'handoff', 'preview', 'composer', 'status'];

function bump(...regions) {
    for (const region of regions) state.versions[region] += 1;
    schedulePaint();
}

function schedulePaint() {
    if (state.frame) return;
    const run = () => {
        state.frame = null;
        paint();
    };
    if (typeof requestAnimationFrame === 'function') {
        const frame = requestAnimationFrame(run);
        state.frame = () => cancelAnimationFrame(frame);
    } else {
        const timer = setTimeout(run, 0);
        state.frame = () => clearTimeout(timer);
    }
}

/** Cancels a paint that has not run yet. */
function cancelPaint() {
    if (!state.frame) return;
    const cancel = state.frame;
    state.frame = null;
    cancel();
}

function paint(force = false) {
    const ui = state.ui;
    if (!ui) return;
    for (const region of REGIONS) {
        if (force || state.painted[region] !== state.versions[region]) {
            PAINTERS[region](ui);
            state.painted[region] = state.versions[region];
        }
    }
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function describeError(error) {
    if (error?.network) return 'The Workshop could not reach the server. Check the connection and try again.';
    const message = String(error?.message ?? error ?? '').trim();
    return message || 'The Workshop could not reply.';
}

const hostContext = () => state.deps.getContext?.() ?? globalThis.SillyTavern?.getContext?.();
const storyActive = () => state.deps.isStoryActive?.() !== false;
function scopeCurrent(scope) {
    return scope && state.scope === scope && storyActive() && sourceIsCurrent(scope, hostContext());
}
function checkScope(scope) {
    if (!scopeCurrent(scope)) throw new Error('The open story changed. Reopen the Workshop to retry.');
}
function resetScope() {
    state.scope = null;
    stopWatch();
    state.charChat?.reset();
    Object.assign(state, { busy: false, turn: null, live: null, source: null, wire: null, sessions: [], activeSession: null,
        loadedKey: '', reloadDone: null, sentSelection: null, draftChip: '', preview: null, undo: null, notice: '', error: '', noteHandoff: null });
    if (state.ui?.input) state.ui.input.value = '';
    bump(...REGIONS);
}
function currentScope() {
    if (!scopeCurrent(state.scope)) {
        resetScope();
        if (!storyActive()) return null;
        const scope = state.scope = captureSource(hostContext());
        scope.signal.addEventListener('abort', () => { if (scope === state.scope) resetScope(); }, { once: true });
    }
    return state.scope;
}

function currentKey() {
    return state.wire?.key ?? '';
}

function getMode() {
    return normaliseWorkshopMode(state.modes.get(currentKey()) ?? state.mode);
}

function setMode(mode) {
    const id = normaliseWorkshopMode(mode);
    state.mode = id;
    if (state.wire) state.modes.set(currentKey(), id);
    bump('personas');
}

function currentThread() {
    const id = state.threads.get(currentKey());
    return state.sessions.find(session => session.id === id) ?? null;
}

function rememberChip(prompt, chip) {
    if (!chip || !prompt) return;
    state.chips.set(prompt, chip);
    while (state.chips.size > 24) state.chips.delete(state.chips.keys().next().value);
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function iconButton(icon, label, className = '', attrs = {}) {
    return button(label, { icon, base: 'sbstory-workshop-button', labelClass: 'sbstory-workshop-button-label', className, attrs });
}

function portrait(persona, className = 'sbstory-workshop-portrait') {
    const known = WORKSHOP_PERSONAS.some(item => item.id === persona);
    const image = h('img', className, '', {
        src: getAssistantIconSrc(persona),
        alt: '',
        'aria-hidden': 'true',
        loading: 'lazy',
        decoding: 'async',
    });
    if (known) {
        image.addEventListener('error', () => {
            const fallback = `/api/characters/assistants/${persona}/portrait`;
            if (image.getAttribute('src') !== fallback) image.setAttribute('src', fallback);
        });
    }
    return image;
}

function appendInline(element, text) {
    for (const segment of parseInline(text)) {
        if (segment.href) {
            element.append(h('a', 'sbstory-workshop-link', segment.text, { href: segment.href, target: '_blank', rel: 'noopener noreferrer' }));
            continue;
        }
        const tag = segment.code ? 'code' : segment.bold ? 'strong' : segment.italic ? 'em' : segment.strike ? 'del' : '';
        if (!tag) {
            element.append(document.createTextNode(segment.text));
            continue;
        }
        const node = h(tag, `sbstory-workshop-${tag}`);
        node.append(document.createTextNode(segment.text));
        element.append(node);
    }
}

async function copyText(text) {
    const value = String(text ?? '');
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(value);
            return true;
        }
    } catch (error) {
        console.warn('[Story Mode] Workshop clipboard write failed, retrying with the selection method', error);
    }
    try {
        const area = h('textarea', 'sbstory-workshop-clipboard');
        area.value = value;
        (document.body ?? document.documentElement).append(area);
        area.select?.();
        const copied = document.execCommand?.('copy');
        area.remove();
        return Boolean(copied);
    } catch (error) {
        console.warn('[Story Mode] Workshop could not copy', error);
        return false;
    }
}

function flashCopied(button) {
    const icon = button.childNodes[0];
    const label = button.childNodes[1];
    button.classList.add('is-copied');
    if (icon) icon.className = 'fa-solid fa-check';
    if (label) label.textContent = 'Copied';
    setTimeout(() => {
        if (button.isConnected === false) return;
        button.classList.remove('is-copied');
        if (icon) icon.className = 'fa-solid fa-copy';
        if (label) label.textContent = button.title || 'Copy';
    }, 1500);
}

function copyButton(text, label = 'Copy code') {
    const button = iconButton('fa-copy', label, 'sbstory-workshop-copy');
    button.addEventListener('click', () => {
        void copyText(text).then(copied => {
            if (copied) flashCopied(button);
            else {
                state.notice = 'Copying was blocked by the browser. Select the text and copy it by hand.';
                bump('status');
            }
        });
    });
    return button;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function buildSkeleton() {
    const ui = {};
    const root = h('div', 'sbstory-workshop');
    root.dataset.sbstoryWorkshop = '';

    ui.root = root;
    ui.personas = h('div', 'sbstory-workshop-personas');
    ui.personas.setAttribute('role', 'group');
    ui.personas.setAttribute('aria-label', 'Who to ask');
    ui.threadbar = h('div', 'sbstory-workshop-threadbar');
    ui.chips = h('div', 'sbstory-workshop-chips');
    ui.chips.setAttribute('role', 'group');
    ui.chips.setAttribute('aria-label', 'Quick brainstorms');
    ui.messages = h('div', 'sbstory-workshop-messages');
    ui.messages.setAttribute('role', 'log');
    ui.messages.setAttribute('aria-label', 'Workshop notes');
    ui.messages.setAttribute('aria-live', 'polite');
    ui.preview = h('section', 'sbstory-workshop-revision');
    ui.preview.setAttribute('aria-label', 'Revision preview');
    ui.preview.hidden = true;
    ui.form = h('form', 'sbstory-workshop-composer');
    ui.input = h('textarea', 'sbstory-workshop-input', '', {
        rows: '4',
        placeholder: 'Ask the Workshop about your story',
        'aria-label': 'Ask the Workshop',
    });
    ui.send = h('button', 'menu_button menu_button_primary sbstory-workshop-send', '', { type: 'submit', 'aria-label': 'Send to the Workshop' });
    ui.status = h('p', 'sbstory-workshop-status');
    ui.status.setAttribute('role', 'status');
    ui.status.setAttribute('aria-live', 'polite');

    ui.input.addEventListener('input', () => {
        state.draftChip = ui.input.dataset.chip ?? '';
    });
    ui.input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        ui.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    ui.form.addEventListener('submit', event => {
        event.preventDefault();
        if (!state.busy) void startTurn();
    });
    ui.send.addEventListener('click', event => {
        if (!state.busy) return;
        event.preventDefault();
        void stopTurn();
    });

    ui.switcher = h('div', 'sbstory-workshop-switcher');
    ui.handoff = h('section', 'sbstory-workshop-handoff');
    ui.handoff.setAttribute('aria-label', 'Send to Author\'s Note');
    ui.handoff.hidden = true;
    ui.character = h('div', 'sbstory-workshop-character');
    ui.character.hidden = true;

    root.append(ui.switcher, ui.personas, ui.threadbar, ui.chips, ui.messages, ui.handoff, ui.preview, ui.form, ui.status, ui.character);
    ui.form.append(ui.input, ui.send);
    return ui;
}

function render(container) {
    if (!container) return;
    if (state.deps.isBlankStory?.()) {
        // Workshop sessions are kept with a character's chat, so there is nowhere to keep one here.
        state.container = null;
        state.ui = null;
        container.replaceChildren(h('p', 'sbstory-workshop-needs-character', 'Workshop needs a story with a character for now.'));
        return;
    }
    if (state.container === container && state.ui?.root?.parentNode === container) {
        if (!scopeCurrent(state.scope)) void refreshBucket();
        return;
    }
    state.container = container;
    state.ui = buildSkeleton();
    state.painted = {};
    container.replaceChildren(state.ui.root);
    paint(true);
    if (state.view === 'character') void mountCharacterChat();
    void refreshBucket();
}

const PAINTERS = {
    switcher(ui) {
        ui.switcher.replaceChildren();
        ui.root.dataset.sbstoryView = state.view;
        ui.character.hidden = state.view !== 'character';
        const views = h('div', 'sbstory-workshop-segmented sbstory-workshop-views', '', { role: 'group', 'aria-label': 'Workshop view' });
        for (const item of WORKSHOP_VIEWS) {
            const tab = h('button', 'menu_button sbstory-workshop-button sbstory-workshop-view', item.label, {
                type: 'button',
                'data-view': item.id,
                'aria-pressed': item.id === state.view ? 'true' : 'false',
            });
            tab.addEventListener('mousedown', event => event.preventDefault());
            tab.addEventListener('click', () => setView(item.id));
            views.append(tab);
        }
        ui.switcher.append(views);
        if (state.view !== 'editorial') return;
        const toggle = iconButton('fa-plug', 'Connections', 'sbstory-workshop-profiles-toggle', { 'aria-expanded': state.profilesOpen ? 'true' : 'false' });
        toggle.addEventListener('click', () => {
            state.profilesOpen = !state.profilesOpen;
            if (state.profilesOpen) void loadAssistantProfiles();
            bump('switcher');
        });
        ui.switcher.append(toggle);
        if (state.profilesOpen) ui.switcher.append(profilesPanel());
    },
    handoff(ui) {
        ui.handoff.replaceChildren();
        const handoff = state.noteHandoff;
        ui.handoff.hidden = !handoff;
        if (!handoff) return;
        ui.handoff.append(h('p', 'sbstory-workshop-preview-title', 'Send to Author\'s Note'));
        ui.handoff.append(h('p', 'sbstory-workshop-handoff-text', excerpt(handoff.text, 320)));
        const hasNote = Boolean(String(handoff.current ?? '').trim());
        ui.handoff.append(h('p', 'sbstory-workshop-handoff-note', hasNote ? 'Add it after the current note, or replace the note?' : 'The Author\'s Note is empty. This becomes the note.'));
        const row = h('div', 'sbstory-workshop-preview-actions');
        const append = h('button', 'menu_button menu_button_primary sbstory-workshop-apply sbstory-workshop-note-append', hasNote ? 'Append' : 'Send', { type: 'button' });
        append.addEventListener('click', () => void sendNoteHandoff('append'));
        row.append(append);
        if (hasNote) {
            const replace = iconButton('fa-right-left', 'Replace', 'sbstory-workshop-note-replace');
            replace.addEventListener('click', () => void sendNoteHandoff('replace'));
            row.append(replace);
        }
        const cancel = iconButton('fa-xmark', 'Cancel', 'sbstory-workshop-note-cancel');
        cancel.addEventListener('click', () => {
            state.noteHandoff = null;
            bump('handoff');
        });
        row.append(cancel);
        ui.handoff.append(row);
    },
    personas(ui) {
        ui.personas.replaceChildren();
        const mode = getMode();
        for (const item of WORKSHOP_MODES) {
            const chip = h('button', 'menu_button sbstory-chip sbstory-workshop-persona');
            chip.setAttribute('type', 'button');
            chip.setAttribute('aria-pressed', item.id === mode ? 'true' : 'false');
            chip.title = item.role;
            chip.addEventListener('mousedown', event => event.preventDefault());
            chip.addEventListener('click', () => setMode(item.id));
            if (item.id === 'room') {
                const stack = h('span', 'sbstory-workshop-room-portraits');
                stack.setAttribute('aria-hidden', 'true');
                for (const persona of ROOM_ORDER) stack.append(portrait(persona, 'sbstory-workshop-portrait sbstory-workshop-room-portrait'));
                chip.append(stack);
            } else chip.append(portrait(item.id));
            chip.append(h('span', 'sbstory-chip-label', item.name));
            ui.personas.append(chip);
        }
    },
    thread(ui) {
        ui.threadbar.replaceChildren();
        if (!state.wire) return;
        const select = h('select', 'sbstory-workshop-thread-select');
        select.setAttribute('aria-label', 'Workshop thread');
        if (!state.sessions.length) select.append(h('option', '', 'No thread yet', { value: '' }));
        for (const session of state.sessions) select.append(h('option', '', session.name || 'Workshop', { value: session.id }));
        const current = currentThread();
        select.value = current?.id ?? '';
        select.disabled = state.busy;
        select.addEventListener('change', () => {
            state.threads.set(currentKey(), select.value);
            state.preview = null;
            state.confirmClear = false;
            bump('messages', 'preview', 'thread');
        });
        const create = iconButton('fa-plus', 'New thread', 'sbstory-workshop-new');
        create.disabled = state.busy;
        create.addEventListener('click', () => void createThread());
        ui.threadbar.append(select, create);
        if (current) {
            const clear = iconButton('fa-trash-can', 'Clear thread', 'sbstory-workshop-clear');
            clear.disabled = state.busy;
            clear.addEventListener('click', () => {
                state.confirmClear = true;
                bump('thread');
            });
            ui.threadbar.append(clear);
        }
        if (state.confirmClear && current) {
            const row = h('div', 'sbstory-workshop-confirm');
            row.setAttribute('role', 'group');
            row.setAttribute('aria-label', 'Clear this thread?');
            row.append(h('span', 'sbstory-workshop-confirm-text', 'Clear this thread?'));
            const yes = iconButton('fa-trash-can', 'Clear', 'sbstory-workshop-confirm-yes');
            yes.addEventListener('click', () => void clearThread());
            const no = iconButton('fa-xmark', 'Keep', 'sbstory-workshop-confirm-no');
            no.addEventListener('click', () => {
                state.confirmClear = false;
                bump('thread');
            });
            row.append(yes, no);
            ui.threadbar.append(row);
        }
    },
    chips(ui) {
        ui.chips.replaceChildren();
        if (!state.wire || !currentThread()) return;
        for (const chip of WORKSHOP_CHIPS) {
            const button = h('button', 'menu_button sbstory-chip sbstory-workshop-quick');
            button.setAttribute('type', 'button');
            button.setAttribute('data-chip', chip.id);
            button.setAttribute('aria-pressed', state.draftChip === chip.id ? 'true' : 'false');
            button.append(h('span', 'sbstory-chip-label', chip.label));
            button.addEventListener('mousedown', event => event.preventDefault());
            button.addEventListener('click', () => void applyChip(chip));
            ui.chips.append(button);
        }
    },
    messages(ui) {
        const list = ui.messages;
        const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 96;
        const fragment = document.createDocumentFragment();
        const thread = currentThread();
        if (!state.wire) {
            fragment.append(h('p', 'sbstory-workshop-empty', 'Open a story to start a Workshop.'));
        } else if (!thread) {
            fragment.append(h('p', 'sbstory-workshop-empty', 'Ask for plot twists, next scene beats or a continuity check.'));
        } else {
            const blocks = foldThread(thread.messages ?? [], { live: state.live, chips: state.chips });
            if (!blocks.length) fragment.append(h('p', 'sbstory-workshop-empty', 'Ask for plot twists, next scene beats or a continuity check.'));
            for (const block of blocks) fragment.append(renderBlock(block));
            if (state.busy && state.turn && state.turn.steps.length > 1) fragment.append(renderSteps(state.turn));
        }
        list.replaceChildren(fragment);
        if (stick || state.live) list.scrollTop = list.scrollHeight;
    },
    preview(ui) {
        ui.preview.replaceChildren();
        const preview = state.preview;
        ui.preview.hidden = !preview;
        if (!preview) return;
        ui.preview.append(h('p', 'sbstory-workshop-preview-title', 'Revision preview'));
        const list = h('ul', 'sbstory-workshop-preview-list');
        preview.revisions.forEach((revision, position) => {
            const result = preview.results[position] ?? { applied: false, error: 'The revision was not run.' };
            const item = h('li', `sbstory-workshop-preview-item ${result.applied ? 'is-applied' : 'is-failed'}`);
            item.append(h('p', 'sbstory-workshop-preview-reason', revision.reason));
            if (result.applied) item.append(changeLine(revision));
            else item.append(h('p', 'sbstory-workshop-preview-error', result.error || 'The revision could not be applied.'));
            list.append(item);
        });
        ui.preview.append(list);
        const row = h('div', 'sbstory-workshop-preview-actions');
        const count = preview.applicable.length;
        const apply = h('button', 'menu_button menu_button_primary sbstory-workshop-apply', count === 1 ? 'Apply 1 change' : `Apply ${count} changes`);
        apply.setAttribute('type', 'button');
        apply.disabled = count === 0;
        apply.addEventListener('click', () => void applyPreview());
        const dismiss = iconButton('fa-xmark', 'Dismiss', 'sbstory-workshop-dismiss');
        dismiss.addEventListener('click', () => {
            state.preview = null;
            bump('preview');
        });
        row.append(apply, dismiss);
        ui.preview.append(row);
    },
    composer(ui) {
        ui.send.replaceChildren();
        ui.send.className = `menu_button ${state.busy ? '' : 'menu_button_primary '}sbstory-workshop-send${state.busy ? ' is-stop' : ''}`;
        const label = state.busy ? 'Stop' : 'Send';
        ui.send.title = state.busy ? 'Stop the reply' : 'Send to the Workshop';
        ui.send.setAttribute('aria-label', ui.send.title);
        ui.send.append(h('i', `fa-solid ${state.busy ? 'fa-stop' : 'fa-paper-plane'}`, '', { 'aria-hidden': 'true' }), h('span', 'sbstory-workshop-send-label', label));
        ui.send.disabled = !state.busy && !state.wire;
        ui.send.classList.toggle('disabled', ui.send.disabled);
        ui.input.disabled = !state.wire;
    },
    status(ui) {
        ui.status.className = 'sbstory-workshop-status';
        ui.status.textContent = '';
        if (state.error) {
            ui.status.classList.add('is-error');
            ui.status.textContent = state.error;
            return;
        }
        if (state.notice) {
            ui.status.classList.add('is-notice');
            if (!state.undo || state.undo.notice !== state.notice) {
                ui.status.textContent = state.notice;
                return;
            }
            ui.status.classList.add('has-undo');
            const undo = iconButton('fa-rotate-left', 'Undo', 'sbstory-workshop-undo');
            undo.disabled = state.undo.busy === true;
            undo.addEventListener('click', () => void undoRevision());
            ui.status.append(h('span', 'sbstory-workshop-status-text', state.notice), undo);
            return;
        }
        if (state.busy && state.turn) {
            const step = state.turn.steps[state.turn.index];
            if (step && (step.state === 'sending' || step.state === 'streaming')) {
                ui.status.classList.add('is-busy');
                const doing = step.state === 'sending' ? 'reading the manuscript' : stageLabel(step.stage).toLowerCase();
                ui.status.textContent = `${personaName(step.persona)} is ${doing}...`;
            }
        }
    },
};

function renderBlock(block) {
    if (block.kind === 'turn') return renderTurn(block);
    if (block.kind === 'note') return renderNote(block);
    return renderUser(block);
}

function renderUser(block) {
    const bubble = h('div', 'sbstory-workshop-user');
    bubble.append(h('p', 'sbstory-workshop-user-text', block.marker ? `${block.name} continues the brainstorm.` : block.text ?? ''));
    return bubble;
}

function renderTurn(block) {
    const section = h('section', 'sbstory-workshop-turn');
    const label = h('p', 'sbstory-workshop-turn-label');
    const stack = h('span', 'sbstory-workshop-room-portraits');
    stack.setAttribute('aria-hidden', 'true');
    for (const persona of ROOM_ORDER) stack.append(portrait(persona, 'sbstory-workshop-portrait sbstory-workshop-room-portrait'));
    label.append(stack, h('span', '', 'Writers\' Room: each answers in turn, reading the notes before'));
    section.append(label, renderUser({ text: block.prompt, chip: block.chip }));
    for (const note of block.notes) section.append(renderNote(note));
    return section;
}

function stepText(step) {
    switch (step.state) {
        case 'queued': return 'Waiting';
        case 'sending': return 'Reading the manuscript';
        case 'streaming': return stageLabel(step.stage);
        case 'done': return 'Done';
        case 'failed': return `Failed: ${step.error || 'no reply'}`;
        case 'unconfirmed': return 'Could not confirm the reply';
        case 'skipped': return 'Skipped';
        default: return '';
    }
}

function renderSteps(turn) {
    const list = h('ul', 'sbstory-workshop-steps');
    list.setAttribute('aria-label', 'Writers\' Room progress');
    for (const step of turn.steps) {
        const item = h('li', `sbstory-workshop-step is-${step.state}`);
        item.append(portrait(step.persona), h('span', 'sbstory-workshop-step-name', personaName(step.persona)), h('span', 'sbstory-workshop-step-state', stepText(step)));
        list.append(item);
    }
    return list;
}

function renderNote(note) {
    const article = h('article', 'sbstory-workshop-note');
    article.dataset.sbstoryPersona = note.persona ?? '';
    const head = h('header', 'sbstory-workshop-note-head');
    const stateText = note.live ? `${stageLabel(note.stage)}...` : note.state === 'failed' ? 'Failed' : note.state === 'unconfirmed' ? 'Unconfirmed' : '';
    head.append(portrait(note.persona), h('strong', 'sbstory-workshop-note-name', note.name));
    if (stateText) head.append(h('span', 'sbstory-workshop-note-state', stateText));
    article.append(head);
    const text = note.text ?? '';
    const live = Boolean(note.live);
    const handoffs = live ? { beats: [], revisions: [] } : workshopHandoffs(text, { anyList: note.chip === 'beats' });
    if (!live && note.state === 'failed') {
        article.append(h('p', 'sbstory-workshop-note-error', note.error || 'The reply failed.'));
    } else if (!live && note.state === 'unconfirmed') {
        article.append(h('p', 'sbstory-workshop-note-error', 'The reply could not be confirmed. Check the thread before sending again.'));
    } else if (!text.trim()) {
        article.append(h('p', 'sbstory-workshop-thinking', note.live ? `Thinking (${stageLabel(note.stage).toLowerCase()})...` : 'Thinking...'));
    } else {
        article.append(renderMarkdown(text, handoffs));
    }
    const footer = h('footer', 'sbstory-workshop-actions');
    if (text.trim()) footer.append(copyButton(text, 'Copy note'));
    if (handoffs.beats.length >= 2) footer.append(beatButton(joinBeats(handoffs.beats.map(item => item.text)), `Send ${handoffs.beats.length} beats to Scene Beat`, 'sbstory-workshop-beat-all'));
    if (handoffs.revisions.length) {
        const preview = iconButton('fa-pen', `Preview & Apply ${handoffs.revisions.length === 1 ? 'Revision' : 'Revisions'}`, 'sbstory-workshop-revise');
        preview.addEventListener('click', () => void openRevisionPreview(handoffs.revisions));
        footer.append(preview);
    }
    if (!live && text.trim() && note.state !== 'failed' && note.state !== 'unconfirmed') {
        const codex = iconButton('fa-book', 'Save to Codex', 'sbstory-workshop-codex');
        codex.addEventListener('click', () => void saveIdeaToCodex(text));
        const handoff = iconButton('fa-feather', 'Send to Author\'s Note', 'sbstory-workshop-note-handoff');
        handoff.addEventListener('click', () => void openNoteHandoff(text));
        footer.append(codex, handoff);
    }
    article.append(footer);
    return article;
}

function joinBeats(beats) {
    return beats.filter(Boolean).join('\n');
}

function beatButton(text, label, className) {
    const button = iconButton('fa-list-check', label, className);
    button.addEventListener('click', () => void insertBeat(text));
    return button;
}

function renderMarkdown(text, handoffs) {
    const container = h('div', 'sbstory-workshop-markdown');
    const beats = new Set(handoffs.beats.map(item => item.text));
    for (const block of markdownToBlocks(text)) {
        switch (block.kind) {
            case 'heading': {
                const node = h('p', `sbstory-workshop-heading is-level-${Math.min(6, block.level)}`);
                appendInline(node, block.text);
                container.append(node);
                break;
            }
            case 'paragraph': {
                const node = h('p', 'sbstory-workshop-p');
                appendInline(node, block.text);
                container.append(node);
                break;
            }
            case 'list': {
                const list = h(block.ordered ? 'ol' : 'ul', 'sbstory-workshop-list');
                for (const item of block.items) {
                    const row = h('li', 'sbstory-workshop-item');
                    const text = h('span', 'sbstory-workshop-item-text');
                    appendInline(text, item);
                    row.append(text);
                    const beat = fitBeat(stripInline(item)).text;
                    if (beat && beats.has(beat)) row.append(beatButton(beat, 'To Scene Beat', 'sbstory-workshop-beat-one'));
                    list.append(row);
                }
                container.append(list);
                break;
            }
            case 'quote': {
                const node = h('blockquote', 'sbstory-workshop-quote');
                appendInline(node, block.text);
                container.append(node);
                break;
            }
            case 'hr':
                container.append(h('hr', 'sbstory-workshop-hr'));
                break;
            case 'code':
                container.append(renderCodeBlock(block));
                break;
            default:
                break;
        }
    }
    return container;
}

function renderCodeBlock(block) {
    const wrap = h('div', 'sbstory-workshop-code');
    wrap.append(copyButton(block.code));
    if (!block.open && block.lang === REVISION_FENCE) {
        const revisions = parseStoryStudioRevisions(`\`\`\`${REVISION_FENCE}\n${block.code}\n\`\`\``);
        const valid = revisions.filter(item => !item.error);
        if (valid.length === 1) {
            wrap.classList.add('is-revision');
            wrap.append(renderRevisionCard(valid[0]));
        }
    } else if (!block.open && BEAT_LANGS.has(block.lang)) {
        const beats = block.code.split('\n').map(stripBullet).filter(Boolean);
        if (beats.length) wrap.append(beatButton(joinBeats(beats), `Send ${beats.length} beats to Scene Beat`, 'sbstory-workshop-beat-all'));
    }
    const pre = h('pre', 'sbstory-workshop-pre');
    pre.append(h('code', `language-${block.lang || 'text'}`, block.code));
    wrap.append(pre);
    return wrap;
}

function changeLine(revision) {
    const line = h('p', 'sbstory-workshop-change');
    if (revision.action === 'append') {
        line.append(h('span', 'sbstory-workshop-change-kind', 'Append: '), h('ins', '', excerpt(revision.replace)));
        return line;
    }
    if (!revision.replace.trim()) {
        line.append(h('span', 'sbstory-workshop-change-kind', 'Remove: '), h('del', '', excerpt(revision.find)));
        return line;
    }
    line.append(h('del', '', excerpt(revision.find)), h('span', 'sbstory-workshop-change-arrow', ' -> '), h('ins', '', excerpt(revision.replace)));
    return line;
}

function renderRevisionCard(revision) {
    const card = h('div', 'sbstory-workshop-revision-card');
    const reason = h('p', 'sbstory-workshop-revision-reason');
    reason.append(h('i', 'fa-solid fa-pen', '', { 'aria-hidden': 'true' }), document.createTextNode(` ${revision.reason}`));
    card.append(reason, changeLine(revision));
    const preview = iconButton('fa-wand-magic-sparkles', 'Preview & Apply', 'sbstory-workshop-revise');
    preview.addEventListener('click', () => void openRevisionPreview([revision]));
    card.append(preview);
    return card;
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

async function resolveSource() {
    const custom = state.deps.getScratchpadSource;
    if (typeof custom === 'function') {
        try {
            const found = await custom();
            if (found) return { source: found, wire: wireOf(found) };
        } catch (error) {
            console.warn('[Story Mode] Workshop source failed', error);
        }
    }
    try {
        const context = await import('../../../../scratchpad/context.js');
        const found = context.currentSource?.();
        return found ? { source: found, wire: context.wireSource ? context.wireSource(found) : wireOf(found) } : null;
    } catch (error) {
        console.warn('[Story Mode] Workshop could not read the Scratchpad source', error);
        return null;
    }
}

function wireOf(source) {
    const wire = { kind: source.kind, key: source.key, label: source.label };
    if (source.legacyKey) wire.legacyKey = source.legacyKey;
    if (source.scope) wire.scope = source.scope;
    if (source.kind === 'general') {
        if (source.avatar) wire.avatar = source.avatar;
        if (source.contextMode) wire.contextMode = source.contextMode;
        if (source.personaId) wire.personaId = source.personaId;
    }
    return wire;
}

function applyBucket(bucket) {
    // A reply that carries no bucket leaves the thread list as it is.
    if (!Array.isArray(bucket?.sessions)) return;
    const sessions = bucket.sessions;
    state.activeSession = sessions.find(session => session.id === bucket?.activeSessionId) ?? sessions[0] ?? null;
    state.sessions = sessions.filter(isWorkshopThread);
    const key = currentKey();
    const remembered = state.threads.get(key);
    const current = state.sessions.find(session => session.id === remembered) ?? state.sessions[0] ?? null;
    if (current) state.threads.set(key, current.id);
    else state.threads.delete(key);
    bump('thread', 'messages', 'chips', 'composer');
}

/** Re-reads the Scratchpad bucket; calls that overlap wait for the one run and see its result. */
function reload(scope = currentScope()) {
    if (!scope) return Promise.resolve();
    checkScope(scope);
    if (state.reloadDone) return state.reloadDone;
    const pending = loadBucket(scope).finally(() => {
        if (state.reloadDone === pending) state.reloadDone = null;
    });
    state.reloadDone = pending;
    return pending;
}

async function refreshBucket() {
    const scope = currentScope();
    if (!scope) return;
    try {
        await Promise.all([reload(scope), state.view === 'character' ? mountCharacterChat(scope) : null]);
    } catch (error) {
        if (!scopeCurrent(scope)) return;
        state.error = describeError(error);
        bump('status');
    }
}

async function loadBucket(scope) {
    const resolved = await resolveSource();
    checkScope(scope);
    if (!resolved || resolved.wire.kind !== 'roleplay') return;
    const result = await api.readBucket(resolved.wire, { signal: scope.signal });
    checkScope(scope);
    state.source = resolved.source;
    state.wire = resolved.wire;
    applyBucket(result?.bucket ?? result);
    state.loadedKey = resolved.wire.key;
}

async function callGetter(name) {
    const reader = state.deps[name];
    if (typeof reader !== 'function') return undefined;
    try {
        return await reader();
    } catch (error) {
        console.warn(`[Story Mode] Workshop ${name} failed`, error);
        return undefined;
    }
}

async function createThread() {
    if (state.busy) return;
    state.error = '';
    state.confirmClear = false;
    bump('thread', 'status');
    try {
        const created = await ensureThread({ force: true });
        if (created) {
            state.notice = 'Started a new Workshop thread.';
            bump('messages', 'status');
        }
    } catch (error) {
        state.error = describeError(error);
        bump('status');
    }
}

async function ensureThread({ force = false, scope = currentScope() } = {}) {
    checkScope(scope);
    const existing = force ? null : currentThread();
    if (existing) return existing;
    if (!state.wire) throw new Error('Open a story to start a Workshop.');
    const mode = getMode();
    const persona = mode === 'room' ? ROOM_ORDER[0] : mode;
    const settings = { roundTable: false, randomReply: false };
    const inherited = state.activeSession?.settings ?? existing?.settings ?? null;
    for (const key of ['connection', 'assistantConnections', 'assistantPrompts', 'assistantTones', 'feedbackTone', 'maxTokens', 'stream']) {
        if (inherited && inherited[key] !== undefined) settings[key] = structuredClone(inherited[key]);
    }
    const result = await api.createSession(state.wire, {
        assistant: persona,
        gender: getAssistantGender(persona),
        name: workshopThreadName(mode, state.sessions.map(session => session.name)),
        settings,
    });
    checkScope(scope);
    const bucket = result?.bucket ?? result;
    if (!bucket?.sessions) throw new Error('The Workshop thread could not be created.');
    applyBucket(bucket);
    const created = state.sessions.find(session => session.id === bucket.activeSessionId) ?? state.sessions[0] ?? null;
    if (created) state.threads.set(currentKey(), created.id);
    bump('thread', 'messages', 'chips');
    return created;
}

async function clearThread() {
    const thread = currentThread();
    state.confirmClear = false;
    if (!thread) {
        bump('thread');
        return;
    }
    try {
        await api.clearSession(state.wire, thread.id);
        state.notice = 'Cleared the Workshop thread.';
        bump('status', 'thread');
        await refreshBucket();
    } catch (error) {
        state.error = describeError(error);
        bump('status', 'thread');
    }
}

async function applyChip(chip) {
    if (state.busy) return;
    if (chip.selection) {
        const selection = await readSelection();
        if (!selection.trim()) {
            state.notice = 'Select a passage in the manuscript first.';
            bump('status');
            return;
        }
    }
    if (state.ui) {
        state.ui.input.value = chip.prompt;
        state.ui.input.dataset.chip = chip.id;
        state.ui.input.focus?.();
    }
    state.draftChip = chip.id;
    state.error = '';
    state.notice = '';
    bump('chips', 'status');
}

async function readSelection() {
    const live = (await callGetter('getSelectedText')) ?? '';
    return String(live).trim() ? live : (state.sentSelection?.text ?? '');
}

/**
 * Send to Workshop: opens the Editorial view with the selected passage loaded under the
 * 'Ask about selection' chip, so the writer only has to press Send (or edit the question first).
 */
export async function sendSelectionToWorkshop(payload) {
    const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
    if (!text || state.deps.isBlankStory?.()) return false;
    state.sentSelection = { text, mesId: Number.isInteger(payload.mesId) ? payload.mesId : null };
    try {
        state.deps.openWorkshopTab?.();
    } catch (error) {
        console.warn('[Story Mode] The Workshop tab could not open', error);
    }
    if (state.view !== 'editorial') {
        state.view = 'editorial';
        bump('switcher');
    }
    const chip = WORKSHOP_CHIPS.find(item => item.id === 'selection');
    if (chip) await applyChip(chip);
    const where = state.sentSelection.mesId === null ? '' : ` from Passage #${state.sentSelection.mesId}`;
    state.notice = `Selection loaded${where}. Press Send to ask about it.`;
    bump('status');
    if (state.ui) paint();
    return true;
}

/**
 * Send to Workshop from the Ideas tab: the idea itself goes into the message box, quoted, so the
 * writer sees every word before pressing Send. A message already begun there is kept above it.
 */
export function sendIdeaToWorkshop(payload) {
    const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
    if (!text || !state.ui || state.busy || state.deps.isBlankStory?.()) return false;
    if (state.view !== 'editorial') {
        state.view = 'editorial';
        bump('switcher');
    }
    const quoted = text.split('\n').map(line => `> ${line}`.trimEnd()).join('\n');
    const typed = state.ui.input.value.trim();
    state.ui.input.value = `${[typed, quoted].filter(Boolean).join('\n\n')}\n\n`;
    delete state.ui.input.dataset.chip;
    state.ui.input.dispatchEvent(new Event('input', { bubbles: true }));
    state.draftChip = '';
    state.error = '';
    state.notice = 'Your idea is in the box. Add a question, then press Send.';
    bump('chips', 'status');
    paint();
    state.ui.input.focus?.();
    return true;
}

async function readCurrentProse() {
    const context = await callGetter('getManuscriptContext');
    if (context !== undefined && context !== null && context !== '') return normaliseManuscriptParts(context).prose;
    try {
        return normaliseManuscriptParts(await readStudioManuscript()).prose;
    } catch {
        return '';
    }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

async function buildNames() {
    let user = '';
    try {
        const context = await import('../../../../scratchpad/context.js');
        user = context.sourceUserName?.(state.source) ?? '';
    } catch {
        user = '';
    }
    if (!user) user = globalThis.SillyTavern?.getContext?.()?.name1 ?? '';
    let character = '';
    try {
        const host = globalThis.SillyTavern?.getContext?.();
        character = host?.characters?.[host?.characterId]?.name ?? '';
    } catch {
        character = '';
    }
    if (!character) character = String(state.source?.label ?? '').split(' - ')[0].trim();
    return { user: clipBytes(user, 100) || 'User', character: clipBytes(character, 200) };
}

function buildGenders() {
    return Object.fromEntries(ROOM_ORDER.map(id => [id, getAssistantGender(id)]));
}

async function acknowledgeConnection(scope, route) {
    checkScope(scope);
    if (route.connectionProfileId) return null;
    const custom = state.deps.acknowledgeConnection;
    if (typeof custom === 'function') return (await custom()) ?? null;
    try {
        const host = await import('../../../../../script.js');
        checkScope(scope);
        try {
            return host.getActiveGenerationAcknowledgement();
        } catch {
            // The settings were not saved yet; save them below.
        }
        let failure = null;
        for (let attempt = 1; attempt <= ACK_ATTEMPTS; attempt += 1) {
            checkScope(scope);
            try {
                if (await host.saveSettings(0, { returnResult: true })) return host.getActiveGenerationAcknowledgement();
            } catch (error) {
                failure = error;
            }
            await sleep(Math.min(1500, 250 * attempt));
        }
        throw failure ?? new Error('Save the active connection settings before generating a reply.');
    } catch (error) {
        console.warn('[Story Mode] Workshop could not acknowledge the active connection', error);
        return null;
    }
}

function watchReplyStep(jobId, persona, scope) {
    return new Promise(resolve => {
        let settled = false;
        let timer = null;
        let stopWatching = null;
        const finish = value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (scopeCurrent(scope)) state.watch = null;
            resolve(value);
        };
        const watch = api.watchReply(jobId, {
            onPreview: preview => {
                if (!scopeCurrent(scope)) return;
                const single = preview && typeof preview === 'object' && preview.replies && typeof preview.replies === 'object'
                    ? Object.values(preview.replies)[0]
                    : preview;
                if (!single || typeof single !== 'object') return;
                state.live = { jobId, persona, name: personaName(persona), stage: single.stage ?? '', text: typeof single.text === 'string' ? single.text : (state.live?.text ?? '') };
                const step = state.turn?.steps[state.turn.index];
                if (step) step.stage = state.live.stage;
                bump('messages', 'status');
            },
            onDone: result => finish(String(result?.state ?? 'unknown')),
        });
        stopWatching = typeof watch === 'function' ? watch : null;
        timer = setTimeout(() => {
            stopWatching?.();
            finish('unknown');
        }, WATCH_TIMEOUT_MS);
        /* A watch that reported its result before the timer existed must not leave the timer running. */
        if (settled) clearTimeout(timer);
        state.watch = {
            stop() {
                stopWatching?.();
                finish('cancelled');
            },
        };
    });
}

function findMessage(sessionId, jobId) {
    const session = state.sessions.find(item => item.id === sessionId);
    return session?.messages?.find(message => message.jobId === jobId) ?? null;
}

async function waitForReply(sessionId, jobId, persona, scope) {
    const watchState = await watchReplyStep(jobId, persona, scope);
    checkScope(scope);
    await reload(scope);
    checkScope(scope);
    let message = findMessage(sessionId, jobId);
    let outcome = resolveReplyOutcome(message, watchState);
    for (const delay of RECOVERY_DELAYS) {
        if (outcome !== 'unknown' && outcome !== 'pending') break;
        await sleep(delay);
        checkScope(scope);
        await reload(scope);
        checkScope(scope);
        message = findMessage(sessionId, jobId);
        outcome = resolveReplyOutcome(message, watchState);
    }
    if (outcome === 'done') return { state: 'done', text: message.text ?? '' };
    if (outcome === 'cancelled') return { state: 'cancelled', error: message?.error ?? 'Stopped.' };
    if (outcome === 'failed') return { state: 'failed', error: message?.error || 'The reply failed.' };
    return { state: 'unconfirmed', error: '' };
}

async function startTurn() {
    const scope = currentScope();
    if (state.busy || !scope) return;
    const ui = state.ui;
    const text = ui?.input ? ui.input.value : '';
    const chip = state.draftChip;
    state.busy = true;
    state.error = '';
    state.notice = '';
    state.preview = null;
    state.confirmClear = false;
    bump('composer', 'status', 'preview', 'thread');
    try {
        const selection = chip === 'selection' ? clipBytes(String(await readSelection()), SELECTION_QUOTE_BYTES) : '';
        checkScope(scope);
        const prompt = buildWorkshopPrompt({ text, chip, selection });
        if (!prompt) {
            state.notice = 'Write a question for the Workshop first.';
            return;
        }
        if (!state.wire) {
            state.notice = 'Open a story to start a Workshop.';
            return;
        }
        if (ui?.input) {
            ui.input.value = '';
            delete ui.input.dataset.chip;
        }
        state.draftChip = '';
        rememberChip(prompt, chip);
        const personas = planRoomTurn(getMode());
        state.turn = { id: `turn-${Date.now()}`, prompt, chip, steps: personas.map(persona => ({ persona, state: 'queued', jobId: '', stage: '', error: '', retried: false })), index: -1, stopped: false };
        const session = await ensureThread({ scope });
        checkScope(scope);
        if (!session) throw new Error('The Workshop thread could not be created.');
        const wire = { ...state.wire };
        const names = await buildNames();
        checkScope(scope);
        const manuscript = await resolveStoryManuscript(state.deps);
        checkScope(scope);
        const system = state.deps.buildRoleSystem?.(ROLE_WORKSHOP, '') ?? '';
        if (!manuscript.text.trim()) state.notice = 'No manuscript to share yet, so the Workshop only saw your question.';
        else if (manuscript.truncated) state.notice = 'The manuscript is longer than the Workshop can share, so part of it was left out.';
        const send = { scope, wire, session, names, manuscript: manuscript.text, system };
        const notes = [];
        for (let index = 0; index < personas.length; index += 1) {
            checkScope(scope);
            const step = state.turn.steps[index];
            if (state.turn.stopped) {
                step.state = 'skipped';
                continue;
            }
            state.turn.index = index;
            step.state = 'sending';
            bump('messages', 'status');
            try {
                const outcome = await runStep({ ...send, prompt, index, total: personas.length, step, notes });
                checkScope(scope);
                if (outcome === 'retry') {
                    index -= 1;
                    continue;
                }
                if (outcome?.state === 'done') notes.push({ name: personaName(step.persona), text: outcome.text });
            } catch (error) {
                if (!scopeCurrent(scope)) return;
                step.state = 'failed';
                step.error = describeError(error);
                state.error = step.error;
                console.warn('[Story Mode] Workshop step failed', error);
                if (error?.pending) break;
            }
            bump('messages', 'status');
        }
        state.live = null;
    } catch (error) {
        if (scopeCurrent(scope)) state.error = describeError(error);
    } finally {
        if (scopeCurrent(scope)) {
            state.busy = false;
            bump('composer', 'messages', 'status', 'thread');
        }
    }
}

async function runStep({ scope, session, wire, manuscript, names, system, prompt, index, total, step, notes }) {
    checkScope(scope);
    let route;
    if (state.deps.getSpeakerRoute) {
        route = await state.deps.getSpeakerRoute(step.persona);
    } else {
        const shared = await state.deps.getWorkshopConnection?.();
        checkScope(scope);
        const own = await state.deps.getAssistantProfile?.(step.persona);
        route = { connectionProfileId: speakerConnection(normaliseConnectionOverride(shared), own)?.profileId ?? '' };
    }
    checkScope(scope);
    state.deps.validateSpeakerRoute?.(route);
    const acknowledgement = await acknowledgeConnection(scope, route);
    checkScope(scope);
    if (state.turn.stopped) return { state: 'cancelled' };
    state.deps.validateSpeakerRoute?.(route);
    const body = buildWorkshopRequest({
        submissionKey: api.newSubmissionKey(), source: wire, sessionId: session.id,
        text: buildRoomStep({ prompt, index, total, name: personaName(step.persona), notes }),
        manuscript, names, genders: buildGenders(), acknowledgement,
        studioSpeaker: { assistant: step.persona, connectionProfileId: route.connectionProfileId ?? '', presetName: route.presetName ?? '', temperature: route.temperature ?? null, system },
    });
    let accepted;
    try {
        accepted = await api.sendReply(body);
        checkScope(scope);
    } catch (error) {
        checkScope(scope);
        if (error?.code === 'active_settings_ack_required' && !step.retried) {
            step.retried = true;
            state.notice = 'Saving the connection settings, then asking again.';
            bump('status');
            await acknowledgeConnection(scope, route);
            checkScope(scope);
            return 'retry';
        }
        if (error?.code === 'SCRATCHPAD_REPLY_PENDING') throw Object.assign(new Error('This session is still replying. Wait for it or press Stop.'), { pending: true });
        throw error;
    }
    const jobId = accepted?.job?.id ?? '';
    if (accepted?.bucket) applyBucket(accepted.bucket);
    if (!jobId) throw new Error('Scratchpad could not confirm the reply. Try sending again to check the original request.');
    step.jobId = jobId;
    step.state = 'streaming';
    bump('messages', 'status');
    const outcome = await waitForReply(session.id, jobId, step.persona, scope);
    checkScope(scope);
    if (outcome.state === 'done') {
        step.state = 'done';
    } else if (outcome.state === 'cancelled') {
        step.state = 'failed';
        step.error = outcome.error || 'Stopped.';
    } else if (outcome.state === 'failed') {
        step.state = 'failed';
        step.error = outcome.error;
    } else {
        step.state = 'unconfirmed';
        step.error = 'The reply could not be confirmed. Check the thread before sending again.';
    }
    return outcome;
}

async function stopTurn() {
    if (!state.busy || !state.turn) return;
    state.turn.stopped = true;
    const step = state.turn.steps[state.turn.index];
    state.watch?.stop();
    state.live = null;
    if (step?.jobId) {
        try {
            await api.cancelReply(step.jobId);
        } catch (error) {
            console.warn('[Story Mode] Workshop could not stop the reply', error);
        }
    }
    state.notice = 'Stopped the Workshop.';
    bump('status', 'messages');
    await refreshBucket();
}

// ---------------------------------------------------------------------------
// Handoffs
// ---------------------------------------------------------------------------

async function insertBeat(text) {
    const beat = fitBeat(text).text;
    if (!beat) return;
    try {
        const custom = state.deps.insertIntoBeat;
        if (typeof custom === 'function') {
            await custom(beat);
        } else {
            await insertBeatIntoDraft(beat);
        }
        state.notice = 'Sent to the Scene Beat draft.';
    } catch (error) {
        console.warn('[Story Mode] Workshop could not fill the Scene Beat draft', error);
        state.error = 'The Scene Beat draft could not be opened.';
    }
    bump('status');
}

async function insertBeatIntoDraft(beat) {
    let field = document.getElementById('sbstory-beat-text');
    const card = document.getElementById('sbstory-beat-draft');
    if (!field || !card || card.hidden) {
        const manuscript = await import('./manuscript.js');
        manuscript.openBeatDraft?.();
        field = document.getElementById('sbstory-beat-text');
    }
    if (!field) throw new Error('The Scene Beat draft is not open.');
    field.value = beat;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus?.();
}

async function openRevisionPreview(revisions) {
    const list = (Array.isArray(revisions) ? revisions : []).filter(item => item && !item.error);
    const scope = state.scope;
    if (!list.length || !scopeCurrent(scope)) return;
    const manuscript = await readCurrentProse();
    if (!scopeCurrent(scope)) return;
    state.preview = { scope, original: manuscript, revisions: list, ...revisionPreview(manuscript, list) };
    state.error = '';
    state.notice = '';
    bump('preview', 'status');
}

async function applyPreview() {
    const preview = state.preview;
    if (!preview || !scopeCurrent(preview.scope)) return;
    const current = () => state.preview === preview && scopeCurrent(preview.scope);
    const apply = state.deps.applyManuscriptRevision;
    if (typeof apply !== 'function') {
        state.error = 'Applying revisions is not set up here.';
        bump('status');
        return;
    }
    try {
        const before = await readCurrentProse();
        if (!current()) return;
        if (before !== preview.original) throw new Error('The manuscript changed. Open the preview again.');
        const outcome = await apply({ text: preview.text, revisions: preview.applicable, results: preview.results });
        if (!current()) return;
        if (outcome === false) throw new Error('The manuscript could not be updated.');
        state.notice = preview.applicable.length === 1 ? 'Applied 1 change to the manuscript.' : `Applied ${preview.applicable.length} changes to the manuscript.`;
        state.undo = { scope: preview.scope, notice: state.notice, before, after: preview.text, busy: false };
        state.preview = null;
        state.error = '';
    } catch (error) {
        if (!current()) return;
        state.undo = null;
        state.error = `The manuscript could not be updated. ${describeError(error)}`.trim();
    }
    bump('preview', 'status');
}

/** Restores the manuscript as it was before the last applied revision, then forgets the undo. */
async function undoRevision() {
    const undo = state.undo;
    if (!undo || undo.busy || !scopeCurrent(undo.scope)) return;
    const restore = state.deps.undoManuscriptRevision;
    if (typeof restore !== 'function') {
        state.undo = null;
        state.error = 'Undo is not set up here.';
        bump('status');
        return;
    }
    undo.busy = true;
    bump('status');
    try {
        const outcome = await restore({ text: undo.before, revised: undo.after });
        if (!scopeCurrent(undo.scope) || state.undo !== undo) return;
        if (outcome === false) throw new Error('The manuscript could not be restored.');
        state.undo = null;
        state.error = '';
        state.notice = 'Undid the revision. The manuscript is back as it was.';
    } catch (error) {
        if (!scopeCurrent(undo.scope) || state.undo !== undo) return;
        undo.busy = false;
        state.error = `The revision could not be undone. ${describeError(error)}`.trim();
    }
    bump('status');
}

async function saveIdeaToCodex(text) {
    const scope = state.scope;
    if (!scopeCurrent(scope)) return;
    const save = state.deps.saveToCodex;
    if (typeof save !== 'function') {
        state.error = 'Saving to the Codex is not set up here.';
        bump('status');
        return;
    }
    try {
        const idea = codexIdea(text);
        await save(idea);
        if (!scopeCurrent(scope)) return;
        state.error = '';
        state.notice = `Saved "${idea.title}" to the Codex. Check the keys before the next send.`;
    } catch (error) {
        if (!scopeCurrent(scope)) return;
        state.error = `The idea could not be saved to the Codex. ${describeError(error)}`.trim();
    }
    bump('status');
}

async function sendNoteHandoff(mode) {
    const handoff = state.noteHandoff;
    if (!handoff || !scopeCurrent(handoff.scope)) return;
    const send = state.deps.sendToAuthorsNote;
    if (typeof send !== 'function') {
        state.noteHandoff = null;
        state.error = 'Sending to the Author\'s Note is not set up here.';
        bump('handoff', 'status');
        return;
    }
    try {
        await send(handoff.text, { mode: mode === 'replace' ? 'replace' : 'append' });
        if (!scopeCurrent(handoff.scope) || state.noteHandoff !== handoff) return;
        state.noteHandoff = null;
        state.error = '';
        state.notice = mode === 'replace' ? 'Replaced the Author\'s Note.' : 'Added to the Author\'s Note.';
    } catch (error) {
        if (!scopeCurrent(handoff.scope) || state.noteHandoff !== handoff) return;
        state.error = `The Author's Note could not be updated. ${describeError(error)}`.trim();
    }
    bump('handoff', 'status');
}

async function openNoteHandoff(text) {
    const scope = state.scope;
    if (!scopeCurrent(scope)) return;
    let current = '';
    try {
        current = String((await state.deps.getAuthorsNote?.()) ?? '');
    } catch {
        current = '';
    }
    if (!scopeCurrent(scope)) return;
    state.noteHandoff = { scope, text: noteHandoffText(text), current };
    bump('handoff');
}

// ---------------------------------------------------------------------------
// Views and per-assistant connections
// ---------------------------------------------------------------------------

function setView(view) {
    const next = view === 'character' ? 'character' : 'editorial';
    if (state.view === next) return;
    state.view = next;
    bump('switcher');
    if (next === 'character') void mountCharacterChat();
}

function characterChat() {
    if (state.charChat) return state.charChat;
    const deps = state.deps;
    const extra = deps.characterChat && typeof deps.characterChat === 'object' ? deps.characterChat : {};
    const pick = (...names) => names.map(name => deps[name]).find(value => typeof value === 'function');
    state.charChat = createCharacterChat({
        isStoryActive: deps.isStoryActive,
        getContext: deps.getContext,
        buildRoleSystem: deps.buildRoleSystem,
        getPassages: pick('getStoryPassages'),
        getChapters: pick('getChapters'),
        getSummariesBefore: pick('getSummariesBefore'),
        getCharacters: pick('getStoryCharacters'),
        checkPerson: pick('checkPerson'),
        getRoleBinding: pick('getRoleBinding'),
        requireConnection: pick('requireConnection'),
        getRoleTemperature: pick('getRoleTemperature'),
        isBusy: pick('isBusy'),
        ...extra,
    });
    return state.charChat;
}

async function mountCharacterChat(scope = currentScope()) {
    const target = state.ui?.character;
    if (!target || !scopeCurrent(scope)) return null;
    try {
        await characterChat().render(target);
    } catch (error) {
        if (!scopeCurrent(scope) || target !== state.ui?.character) return null;
        console.warn('[Story Mode] Character Chat could not open', error);
        const failure = h('p', 'sbstory-charchat-status is-error', `Character Chat could not open. ${describeError(error)}`.trim());
        failure.setAttribute('role', 'alert');
        target.replaceChildren(failure);
    }
    return scopeCurrent(scope) && target === state.ui?.character ? state.charChat : null;
}

/** Switches to Character Chat locked at a passage (or the latest one with `null`). */
export async function openCharacterChat(mesId = null) {
    const scope = currentScope();
    if (!scope || state.deps.isBlankStory?.()) return null;
    try {
        state.deps.openWorkshopTab?.();
    } catch (error) {
        console.warn('[Story Mode] The Workshop tab could not open', error);
    }
    state.view = 'character';
    bump('switcher');
    if (state.ui) paint();
    const chat = await mountCharacterChat(scope);
    if (!scopeCurrent(scope)) return null;
    chat?.openAtCutoff(mesId);
    return chat;
}

async function loadAssistantProfiles() {
    const lister = state.deps.listConnectionProfiles;
    try {
        const listed = typeof lister === 'function' ? await lister() : [];
        state.profiles = (Array.isArray(listed) ? listed : []).filter(item => item && typeof item.id === 'string' && item.id);
    } catch {
        state.profiles = [];
    }
    const getter = state.deps.getAssistantProfile;
    const next = {};
    for (const persona of ROOM_ORDER) {
        try {
            const value = typeof getter === 'function' ? await getter(persona) : null;
            if (typeof value === 'string' && value.trim()) next[persona] = value.trim();
        } catch {
            continue;
        }
    }
    state.assistantProfiles = next;
    bump('switcher');
}

function profilesPanel() {
    const panel = h('div', 'sbstory-workshop-profiles', '', { role: 'group', 'aria-label': 'Connection for each assistant' });
    panel.append(h('p', 'sbstory-workshop-profiles-note', 'Give Miso, Taro or Nori a connection of their own. Workshop connection uses the Workshop role.'));
    for (const persona of WORKSHOP_PERSONAS) {
        const field = h('label', 'sbstory-workshop-profile-field');
        field.append(h('span', 'sbstory-workshop-profile-name', persona.name));
        const select = h('select', 'sbstory-workshop-profile-select', '', { 'data-assistant': persona.id, 'aria-label': `${persona.name} connection` });
        select.append(h('option', '', 'Workshop connection', { value: '' }));
        for (const profile of state.profiles) select.append(h('option', '', profile.name || profile.id, { value: profile.id }));
        const current = state.assistantProfiles[persona.id] ?? '';
        if (current && !state.profiles.some(profile => profile.id === current)) select.append(h('option', '', 'Saved profile (not found)', { value: current }));
        select.value = current;
        select.disabled = state.busy;
        select.addEventListener('change', () => void saveAssistantProfile(persona.id, select.value));
        field.append(select);
        panel.append(field);
    }
    return panel;
}

async function saveAssistantProfile(persona, profileId) {
    const setter = state.deps.setAssistantProfile;
    if (typeof setter !== 'function') {
        state.error = 'Per-assistant connections are not set up here.';
        bump('status');
        return;
    }
    try {
        await setter(persona, profileId);
        if (profileId) state.assistantProfiles[persona] = profileId;
        else delete state.assistantProfiles[persona];
        state.error = '';
        state.notice = profileId ? `${personaName(persona)} now uses its own connection.` : `${personaName(persona)} uses the Workshop connection again.`;
    } catch (error) {
        state.error = `The connection could not be saved. ${describeError(error)}`.trim();
    }
    bump('switcher', 'status');
}

// ---------------------------------------------------------------------------
// Installation
// ---------------------------------------------------------------------------

function injectStyle() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    const link = h('link', '', '', { rel: 'stylesheet', id: STYLE_ID });
    link.href = styleUrl('workshop.css');
    (document.head ?? document.documentElement).append(link);
}

function stopWatch() {
    state.watch?.stop();
    state.watch = null;
}

/**
 * Installs the Workshop on the Story Studio inspector's 'workshop' tab.
 *
 * Every dependency is optional:
 * - `registerInspectorPanel(name, { render })`: the Studio registrar.
 * - `getMountPoint(name)`: finds the panel before the Studio is mounted.
 * - `getManuscriptContext()`: the manuscript (prose, outline, beats, rules, direction, Author's Note) as a string or object.
 * - `getSelectedText()`: the passage selected in the manuscript.
 * - `insertIntoBeat(text)`: drops beats into the Scene Beat draft (several beats arrive one per line).
 * - `applyManuscriptRevision({ text, revisions, results })`: applies a reviewed revision preview.
 * - `getWorkshopConnection()`: a connection profile id (or `{ profileId }`) the Workshop should use instead of the session's own.
 * - `getPaperToken()`: accepted for the host's paper context; the Workshop does not depend on it.
 * - `getScratchpadSource()`: the Scratchpad source to use, instead of the open chat.
 * - `acknowledgeConnection()`: supplies the active-connection acknowledgement instead of the host's save flow.
 * - `undoManuscriptRevision({ text, revised })`: restores the manuscript from before the last applied revision.
 * - `saveToCodex({ title, content, keys })`, `sendToAuthorsNote(text, { mode })`, `getAuthorsNote()`: note handoffs.
 * - `getAssistantProfile(id)`, `setAssistantProfile(id, profileId)`, `listConnectionProfiles()`: per-assistant connections.
 * - `getStoryPassages()`, `getStoryCharacters()`, `getChapters()`, `getSummariesBefore(mesId)`, `characterChat`: Character Chat.
 *
 * Returns `{ stop, refresh, setMode, openCharacterChat, sendSelection }`.
 */
export function installWorkshop(deps = {}) {
    stopWatch();
    cancelPaint();
    state.stopOpener?.();
    state.charChat?.stop?.();
    const previous = state.onGenderChange;
    if (previous && typeof window !== 'undefined') window.removeEventListener('neconyan:assistant-gender-changed', previous);
    state.unregister?.();
    Object.assign(state, {
        scope: null,
        reloadDone: null,
        deps: { ...deps },
        ui: null,
        container: null,
        source: null,
        wire: null,
        sessions: [],
        activeSession: null,
        loadedKey: '',
        loading: false,
        reloadAgain: false,
        threads: new Map(),
        modes: new Map(),
        chips: new Map(),
        draftChip: '',
        busy: false,
        live: null,
        turn: null,
        error: '',
        notice: '',
        preview: null,
        confirmClear: false,
        override: null,
        view: 'editorial',
        undo: null,
        noteHandoff: null,
        assistantProfiles: {},
        profiles: [],
        profilesOpen: false,
        charChat: null,
        sentSelection: null,
        stopOpener: setCharacterChatOpener(mesId => void openCharacterChat(mesId)),
        versions: { switcher: 0, personas: 0, thread: 0, chips: 0, messages: 0, handoff: 0, preview: 0, composer: 0, status: 0 },
        painted: {},
        unregister: null,
        onGenderChange: null,
    });
    injectStyle();
    const register = deps.registerInspectorPanel;
    if (typeof register === 'function') {
        try {
            state.unregister = register('workshop', { render }) ?? null;
        } catch (error) {
            console.error('[Story Mode] Workshop panel failed', error);
        }
    }
    if (!state.unregister) {
        const mount = typeof deps.getMountPoint === 'function' ? deps.getMountPoint('workshop') : null;
        render(mount ?? (typeof document === 'undefined' ? null : document.getElementById(PANEL_ID)));
    }
    const onGenderChange = () => bump('personas', 'messages');
    state.onGenderChange = onGenderChange;
    if (typeof window !== 'undefined') window.addEventListener('neconyan:assistant-gender-changed', onGenderChange);
    return {
        stop() {
            resetScope();
            stopWatch();
            state.unregister?.();
            state.unregister = null;
            if (state.onGenderChange && typeof window !== 'undefined') window.removeEventListener('neconyan:assistant-gender-changed', state.onGenderChange);
            state.onGenderChange = null;
            cancelPaint();
            state.stopOpener?.();
            state.stopOpener = null;
            state.charChat?.stop?.();
            state.charChat = null;
            state.ui = null;
            state.busy = false;
        },
        refresh() {
            return refreshBucket();
        },
        setMode(mode) {
            setMode(mode);
        },
        openCharacterChat(mesId = null) {
            return openCharacterChat(mesId);
        },
        sendSelection(payload) {
            return sendSelectionToWorkshop(payload);
        },
        sendIdea(payload) {
            return sendIdeaToWorkshop(payload);
        },
    };
}
