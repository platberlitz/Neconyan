/**
 * Story Studio Export: the manuscript as Markdown, a styled HTML page, plain
 * text, or a Story Bundle that also carries the outline, beats, lore, archive,
 * Librarian state and prompt blocks. Importing a bundle only adds the extras
 * the writer ticks; the manuscript itself is never replaced.
 *
 * Everything above the dialog section is pure (or talks to the host through
 * api.js only) and is covered by tests/story-studio-export.test.js.
 */
import * as api from './api.js';
import { CHAT_KEY, countWords, endsMidSentence, isCompactedProse, isManuscriptBlock, savedStoryTitle } from './core.js';
import { normalizeOutline } from './binder.js';
import { normalizeBeats } from './beats.js';
import { FONT_STACKS, LINE_HEIGHTS, PAGE_WIDTHS, PAPERS, resolvePaper } from './papers.js';
import { normalizeArchive, readArchiveState, replaceArchive, setArchivedCount } from './archive.js';
import { assertCurrentSource, captureSource, sourceIsCurrent, validArchive } from './state-contract.js';
import { normaliseLibrarianState } from './librarian.js';
import {
    MAX_CUSTOM_BLOCKS,
    activePromptConfig,
    chatPromptConfig,
    globalPromptConfig,
    importErrataBlocks,
    newBlockId,
    normalizeBlock,
    normalizePromptConfig,
    promptConfigProblem,
    savePromptConfig,
} from './prompt-blocks.js';
import { button, h } from './dom.js';
import { castForExport, hasPrivateParts, loreForExport, normaliseCast } from './cast-model.js';
import { hasUnchosenIdeas, ideasForExport } from './ideas-model.js';

export const BUNDLE_FORMAT = 'neconyan-story';
export const BUNDLE_VERSION = 1;
export const BUNDLE_EXTENSION = '.neconyan-story.json';
/** Largest bundle read or parsed, in bytes (a long novel with its archive fits well inside). */
export const MAX_BUNDLE_BYTES = 24 * 1024 * 1024;
export const EXPORT_FORMATS = Object.freeze(['markdown', 'html', 'text', 'bundle']);
export const FORMAT_EXTENSIONS = Object.freeze({ markdown: '.md', html: '.html', text: '.txt', bundle: BUNDLE_EXTENSION, zip: '.zip' });
export const TYPEFACES = Object.freeze({ serif: 'book-serif', sans: 'plain-sans' });

const LIMITS = Object.freeze({
    title: 120,
    chapters: 2000,
    scenes: 2000,
    passages: 100000,
    passageChars: 8 * 1024 * 1024,
    lore: 2000,
    loreChars: 200000,
    loreKeys: 64,
    archive: 2000,
    archiveChars: 200000,
    legacyErrata: 200,
    legacyChars: 8000,
});

const ERRATA_NOTE = 'Imported from Errata as a read-only note. It is never sent to the model.';
const NOT_A_BUNDLE = 'This file is not a Story Bundle.';
const TOO_LARGE = 'That file is too large for a Story Bundle.';
const DEFAULT_PAPER = 'parchment';
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu;

// ---------------------------------------------------------------- small helpers

function isPlain(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanTitle(value) {
    return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, LIMITS.title);
}

function cleanText(value, max) {
    return typeof value === 'string' ? value.replace(/\r\n?/gu, '\n').slice(0, max) : '';
}

function wholeNumber(value) {
    const number = Number(value);
    return value !== null && value !== '' && Number.isInteger(number) && number >= 0 ? number : null;
}

function isoDate(value) {
    const text = typeof value === 'string' ? value : '';
    return text && !Number.isNaN(Date.parse(text)) ? new Date(text).toISOString() : '';
}

/** A JSON-safe deep copy, so nothing but plain data leaves or enters a bundle. */
function plainCopy(value) {
    try {
        return JSON.parse(JSON.stringify(value ?? null));
    } catch {
        return null;
    }
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/gu, '&amp;')
        .replace(/</gu, '&lt;')
        .replace(/>/gu, '&gt;')
        .replace(/"/gu, '&quot;')
        .replace(/'/gu, '&#39;');
}

/** The story's name: its saved title, the blank story's, group's or character's name, or 'Story'. */
export function defaultStoryTitle(context) {
    const who = context?.standaloneStory
        ? context.standaloneStory.title
        : context?.groupId != null
            ? context?.groups?.find((group) => String(group?.id) === String(context.groupId))?.name
            : context?.name2;
    return cleanTitle(savedStoryTitle(context)) || cleanTitle(who) || 'Story';
}

/** A file name base built from the title: no path or reserved characters, no leading or trailing dots, at most 80 characters. */
export function safeFileName(title) {
    const base = String(title ?? '')
        .normalize('NFC')
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .replace(/^[.\s]+|[.\s]+$/gu, '')
        .slice(0, 80)
        .trim();
    return base || 'Story';
}

/** The download name for a format: markdown, html, text, bundle or zip. */
export function exportFileName(title, format) {
    const extension = FORMAT_EXTENSIONS[format] ?? FORMAT_EXTENSIONS.text;
    return [safeFileName(title), extension].join('');
}

// ---------------------------------------------------------------- the model

/**
 * The chat as an ordered book: `{ title, words, passages, chapters: [{ id, title, words,
 * scenes: [{ id, title, words, passages: [{ index, text, joined, compacted? }] }] }] }`.
 * Headings come from the outline and open where they are anchored; prose before the first
 * heading lands in an untitled opening section, and sections without prose are dropped.
 * Compacted prose counts as normal prose, system notes are left out, and `joined` marks a
 * passage that runs on from one that stopped mid-sentence, exactly as the manuscript joins them.
 * Options: `{ title, locale, countWords }`.
 */
export function exportModel(context, meta = {}, options = {}) {
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    const outline = normalizeOutline(meta?.outline ?? context?.chatMetadata?.[CHAT_KEY]?.outline);
    const count = typeof options.countWords === 'function' ? options.countWords : countWords;
    const locale = options.locale ?? context?.getCurrentLocale?.();
    const headings = new Map();
    for (const entry of outline) {
        if (!headings.has(entry.anchor)) headings.set(entry.anchor, []);
        headings.get(entry.anchor).push(entry);
    }
    const chapters = [];
    let chapter = null;
    let scene = null;
    let previous = null;
    let words = 0;
    let passages = 0;
    const openChapter = (entry) => {
        chapter = { id: entry?.id ?? null, title: entry?.title ?? '', words: 0, scenes: [] };
        chapters.push(chapter);
        scene = null;
    };
    const openScene = (entry) => {
        if (!chapter) openChapter(null);
        scene = { id: entry?.id ?? null, title: entry?.title ?? '', words: 0, passages: [] };
        chapter.scenes.push(scene);
    };
    chat.forEach((message, index) => {
        for (const entry of headings.get(index) ?? []) {
            if (entry.kind === 'chapter') openChapter(entry);
            else openScene(entry);
        }
        if (!isManuscriptBlock(message)) return;
        const text = String(message.mes ?? '').trim();
        if (!text) return;
        if (!scene) openScene(null);
        const passage = { index, text, joined: previous !== null && endsMidSentence(previous) };
        if (isCompactedProse(message)) passage.compacted = true;
        const passageWords = count(text, locale);
        scene.passages.push(passage);
        scene.words += passageWords;
        chapter.words += passageWords;
        words += passageWords;
        passages++;
        previous = message.mes;
    });
    const kept = chapters
        .map((item) => ({ ...item, scenes: item.scenes.filter((part) => part.passages.length > 0) }))
        .filter((item) => item.scenes.length > 0);
    return {
        title: cleanTitle(options.title) || defaultStoryTitle(context),
        words,
        passages,
        chapters: kept,
    };
}

/** One section's prose: a passage after a mid-sentence stop runs on with a space, any other starts a new paragraph. */
export function sectionText(passages) {
    let out = '';
    for (const passage of Array.isArray(passages) ? passages : []) {
        const text = String(passage?.text ?? '').trim();
        if (!text) continue;
        if (out) out += passage.joined ? ' ' : '\n\n';
        out += text;
    }
    return out;
}

function paragraphs(text) {
    return String(text ?? '').split(/\n\s*\n/u).map((part) => part.trim()).filter(Boolean);
}

/** Markdown control characters in a heading are escaped so a title reads as written. */
function markdownHeading(text) {
    return cleanTitle(text).replace(/([\\`*_[\]#<>])/gu, '\\$1');
}

/** `#` title, `##` chapters, `###` scenes, then the prose as written. */
export function toMarkdown(model) {
    const parts = [];
    if (model?.title) parts.push(['#', markdownHeading(model.title)].join(' '));
    for (const chapter of model?.chapters ?? []) {
        if (chapter.title) parts.push(['##', markdownHeading(chapter.title)].join(' '));
        for (const scene of chapter.scenes ?? []) {
            if (scene.title) parts.push(['###', markdownHeading(scene.title)].join(' '));
            const body = sectionText(scene.passages);
            if (body) parts.push(body);
        }
    }
    return parts.length ? `${parts.join('\n\n')}\n` : '';
}

/** Headings on their own lines, an extra blank line before each chapter, and the prose untouched. */
export function toPlainText(model) {
    let out = model?.title ? cleanTitle(model.title) : '';
    const add = (text, gap = '\n\n') => {
        if (!text) return;
        out = out ? out + gap + text : text;
    };
    for (const chapter of model?.chapters ?? []) {
        if (chapter.title) add(cleanTitle(chapter.title), '\n\n\n');
        for (const scene of chapter.scenes ?? []) {
            if (scene.title) add(cleanTitle(scene.title));
            add(sectionText(scene.passages));
        }
    }
    return out ? `${out}\n` : '';
}

// ---------------------------------------------------------------- HTML

/** The palette for an HTML export: a stock id, a resolved paper or palette object, else Warm Parchment. */
export function exportPalette(paper) {
    const fallback = PAPERS[DEFAULT_PAPER];
    if (typeof paper === 'string') return Object.hasOwn(PAPERS, paper) ? PAPERS[paper] : fallback;
    if (!isPlain(paper)) return fallback;
    const base = Object.hasOwn(PAPERS, paper.id) ? PAPERS[paper.id] : fallback;
    const pick = (key) => (typeof paper[key] === 'string' && HEX.test(paper[key]) ? paper[key] : base[key]);
    return {
        ...base,
        tone: paper.tone === 'dark' || paper.tone === 'light' ? paper.tone : base.tone,
        desk: pick('desk'),
        sheet: pick('sheet'),
        ink: pick('ink'),
        muted: pick('muted'),
        border: pick('border'),
        highlight: pick('highlight'),
    };
}

/** 'serif', 'sans' or a font id from papers.js; anything else is the clean sans. */
export function exportFont(font) {
    if (typeof font === 'string' && Object.hasOwn(TYPEFACES, font)) return FONT_STACKS[TYPEFACES[font]];
    if (typeof font === 'string' && Object.hasOwn(FONT_STACKS, font)) return FONT_STACKS[font];
    return FONT_STACKS[TYPEFACES.sans];
}

/** Escaped text with the prose's own **bold** and *italic* markers turned into tags. */
function inlineHtml(line) {
    return escapeHtml(line)
        .replace(/\*\*([^*\n]+?)\*\*/gu, '<strong>$1</strong>')
        .replace(/\*([^*\n]+?)\*/gu, '<em>$1</em>');
}

function paragraphHtml(text) {
    return `<p>${text.split('\n').map(inlineHtml).join('<br>\n')}</p>`;
}

function htmlLang(value) {
    return typeof value === 'string' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/iu.test(value) ? value : 'en';
}

/**
 * A standalone page in the chosen paper's sheet and ink colours with serif or sans type.
 * Every piece of text is escaped, and the page has no scripts, links or other external
 * resources. Options: `{ paper, font, title, width, lineHeight, paragraph, lang }`.
 */
export function toHtml(model, options = {}) {
    const palette = exportPalette(options.paper);
    const font = exportFont(options.font);
    const measure = (PAGE_WIDTHS[options.width] ?? PAGE_WIDTHS.trade).measure;
    const leading = (LINE_HEIGHTS[options.lineHeight] ?? LINE_HEIGHTS.book).value;
    const scheme = palette.tone === 'dark' ? 'dark' : 'light';
    const title = cleanTitle(options.title) || cleanTitle(model?.title) || 'Story';
    const body = [`<header><h1>${escapeHtml(title)}</h1></header>`];
    for (const chapter of model?.chapters ?? []) {
        const scenes = [];
        if (chapter.title) scenes.push(`<h2>${escapeHtml(cleanTitle(chapter.title))}</h2>`);
        for (const scene of chapter.scenes ?? []) {
            const parts = [];
            if (scene.title) parts.push(`<h3>${escapeHtml(cleanTitle(scene.title))}</h3>`);
            parts.push(...paragraphs(sectionText(scene.passages)).map(paragraphHtml));
            scenes.push(`<section class="scene">\n${parts.join('\n')}\n</section>`);
        }
        body.push(`<section class="chapter">\n${scenes.join('\n')}\n</section>`);
    }
    const css = [
        `:root { color-scheme: ${scheme}; }`,
        `html { background: ${palette.desk}; }`,
        `body { margin: 0; background: ${palette.desk}; color: ${palette.ink}; font-family: ${font.stack}; font-size: 1.125rem; line-height: ${leading}; -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }`,
        `main { box-sizing: border-box; max-width: calc(${measure} + 7rem); min-height: 100vh; margin: 0 auto; padding: 4rem 3.5rem 5rem; background: ${palette.sheet}; color: ${palette.ink}; overflow-wrap: break-word; }`,
        `h1, h2, h3 { color: ${palette.ink}; font-weight: 600; line-height: 1.25; text-wrap: balance; }`,
        'h1 { margin: 0 0 2.5rem; font-size: 2rem; text-align: center; }',
        `h2 { margin: 3.5rem 0 1.5rem; padding-top: 2rem; border-top: 1px solid ${palette.border}; font-size: 1.5rem; text-align: center; }`,
        'section.chapter:first-of-type h2 { margin-top: 0; padding-top: 0; border-top: 0; }',
        `h3 { margin: 2.5rem 0 1rem; color: ${palette.muted}; font-size: 1.1rem; letter-spacing: 0.02em; }`,
        options.paragraph === 'indent' ? 'p { margin: 0; } p + p { text-indent: 1.5em; }' : 'p { margin: 0 0 1em; }',
        'em { font-style: italic; } strong { font-weight: 700; }',
        `::selection { background: ${palette.highlight}; color: ${palette.ink}; }`,
        '@media (max-width: 640px) { body { font-size: 1.0625rem; } main { padding: 2.5rem 1.25rem 3.5rem; } h1 { font-size: 1.6rem; } }',
        `@media print { html, body { background: ${palette.sheet}; } main { max-width: none; min-height: 0; padding: 0; } h2 { break-before: page; border-top: 0; } section.chapter:first-of-type h2 { break-before: auto; } }`,
    ].join('\n');
    return [
        '<!DOCTYPE html>',
        `<html lang="${escapeHtml(htmlLang(options.lang))}">`,
        '<head>',
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<meta name="color-scheme" content="${scheme}">`,
        '<meta name="generator" content="Neconyan Meownuscript">',
        `<title>${escapeHtml(title)}</title>`,
        `<style>\n${css}\n</style>`,
        '</head>',
        '<body>',
        '<main>',
        body.join('\n'),
        '</main>',
        '</body>',
        '</html>',
        '',
    ].join('\n');
}

// ---------------------------------------------------------------- the Story Bundle

function normalizePassage(raw, fallbackIndex) {
    if (!isPlain(raw)) return null;
    const text = cleanText(raw.text, LIMITS.passageChars).trim();
    if (!text) return null;
    const passage = { index: wholeNumber(raw.index) ?? fallbackIndex, text, joined: raw.joined === true };
    if (raw.compacted === true) passage.compacted = true;
    return passage;
}

function sumWords(list) {
    return list.reduce((total, item) => total + item.words, 0);
}

/** The manuscript part of a bundle, bounded, with its word counts kept or recounted. */
export function normalizeManuscript(raw) {
    const source = isPlain(raw) ? raw : {};
    let budget = LIMITS.passages;
    const chapters = [];
    for (const rawChapter of (Array.isArray(source.chapters) ? source.chapters : []).slice(0, LIMITS.chapters)) {
        if (!isPlain(rawChapter)) continue;
        const scenes = [];
        for (const rawScene of (Array.isArray(rawChapter.scenes) ? rawChapter.scenes : []).slice(0, LIMITS.scenes)) {
            if (!isPlain(rawScene) || budget <= 0) continue;
            const passages = (Array.isArray(rawScene.passages) ? rawScene.passages : [])
                .slice(0, budget)
                .map((item, index) => normalizePassage(item, index))
                .filter(Boolean);
            if (!passages.length) continue;
            budget -= passages.length;
            scenes.push({
                id: typeof rawScene.id === 'string' ? rawScene.id.slice(0, 80) : null,
                title: cleanTitle(rawScene.title),
                words: wholeNumber(rawScene.words) ?? passages.reduce((total, passage) => total + countWords(passage.text), 0),
                passages,
            });
        }
        if (!scenes.length) continue;
        chapters.push({
            id: typeof rawChapter.id === 'string' ? rawChapter.id.slice(0, 80) : null,
            title: cleanTitle(rawChapter.title),
            words: wholeNumber(rawChapter.words) ?? sumWords(scenes),
            scenes,
        });
    }
    return {
        title: cleanTitle(source.title),
        words: wholeNumber(source.words) ?? sumWords(chapters),
        passages: chapters.reduce((total, chapter) => total + chapter.scenes.reduce((sum, scene) => sum + scene.passages.length, 0), 0),
        chapters,
    };
}

function keyList(value) {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    return list.map((key) => cleanText(String(key ?? ''), 200).trim()).filter(Boolean).slice(0, LIMITS.loreKeys);
}

/** Lorebook entries reduced to what a reader or another app needs: names, keys and content. */
export function normalizeLore(raw) {
    return (Array.isArray(raw) ? raw : [])
        .filter(isPlain)
        .slice(0, LIMITS.lore)
        .map((entry) => ({
            uid: wholeNumber(entry.uid),
            world: cleanTitle(entry.world),
            title: cleanText(entry.title ?? entry.comment, 200).trim(),
            keys: keyList(entry.keys ?? entry.key),
            secondaryKeys: keyList(entry.secondaryKeys ?? entry.keysecondary),
            content: cleanText(entry.content, LIMITS.loreChars),
            disabled: entry.disabled === true || entry.disable === true,
            constant: entry.constant === true,
        }))
        .filter((entry) => entry.content.trim() || entry.title || entry.keys.length);
}

/** Archive entries with their prose bounded and the stored message reduced to plain data. */
export function normalizeBundleArchive(raw) {
    return normalizeArchive(raw).slice(0, LIMITS.archive).map((entry) => {
        const message = isPlain(entry.message) ? plainCopy(entry.message) ?? {} : {};
        delete message.mes;
        delete message.swipes;
        return {
            id: entry.id.slice(0, 120),
            archivedAt: isoDate(entry.archivedAt),
            reason: cleanText(entry.reason, 400).trim(),
            originalIndex: wholeNumber(entry.originalIndex) ?? 0,
            chapterTitle: cleanTitle(entry.chapterTitle),
            beforeAnchorRev: cleanText(entry.beforeAnchorRev, 80),
            afterAnchorRev: cleanText(entry.afterAnchorRev, 80),
            text: cleanText(entry.text, LIMITS.archiveChars),
            swipes: (Array.isArray(entry.swipes) ? entry.swipes : []).slice(0, 64).map((swipe) => cleanText(String(swipe ?? ''), LIMITS.archiveChars)),
            swipeId: wholeNumber(entry.swipeId) ?? 0,
            message,
        };
    });
}

/** Legacy Errata prompt blocks as plain records with simple fields only; they are only ever imported as notes. */
export function normalizeLegacyErrata(raw) {
    const items = Array.isArray(raw) ? raw : isPlain(raw) ? (raw.blocks ?? raw.prompts ?? raw.customBlocks ?? raw.entries ?? []) : [];
    return (Array.isArray(items) ? items : []).filter(isPlain).slice(0, LIMITS.legacyErrata).map((item) => {
        const out = {};
        for (const [key, value] of Object.entries(item)) {
            if (typeof value === 'string') out[key] = cleanText(value, LIMITS.legacyChars);
            else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
            else if (typeof value === 'boolean') out[key] = value;
            else if (key === 'roles' && Array.isArray(value)) out.roles = value.filter((role) => typeof role === 'string').slice(0, 8);
        }
        return out;
    });
}

/**
 * The Librarian state through its own normaliser. A null passage index is dropped first:
 * the normaliser reads `Number(null)` as passage 0, which would turn 'nothing analysed
 * yet' into 'passage 0 analysed' on every round trip.
 */
export function normalizeBundleLibrarian(raw) {
    const state = isPlain(raw) ? plainCopy(raw) ?? {} : {};
    if (state.lastAnalyzedMesId === null) delete state.lastAnalyzedMesId;
    for (const key of ['contradictions', 'suggestions', 'timelineEvents', 'activity']) {
        if (!Array.isArray(state[key])) continue;
        for (const item of state[key]) {
            if (isPlain(item) && item.mesId === null) delete item.mesId;
        }
    }
    return normaliseLibrarianState(state);
}

/**
 * The whole story as one JSON document. `meta` may carry `title` and `exportedAt`. Private notes and
 * people switched Off stay out, along with their Codex entries, unless `includePrivate` is set. Of the
 * ideas only the chosen ones go in, unless `includeIdeas` is set too.
 */
export function buildStoryBundle({ model, outline = [], beats = [], lore = [], archive = [], librarian = null, promptBlocks = null, cast = null, ideas = null, includePrivate = false, includeIdeas = includePrivate, meta = {} } = {}) {
    const sharedIdeas = ideasForExport(ideas, { includePrivate: includeIdeas });
    const people = normaliseCast(cast);
    const shared = castForExport(people, { includePrivate });
    const manuscript = normalizeManuscript(model);
    const title = cleanTitle(meta?.title) || manuscript.title || 'Story';
    return {
        format: BUNDLE_FORMAT,
        version: BUNDLE_VERSION,
        exportedAt: isoDate(meta?.exportedAt) || new Date().toISOString(),
        title,
        manuscript: { ...manuscript, title: manuscript.title || title },
        outline: normalizeOutline(outline),
        beats: normalizeBeats(beats),
        lore: normalizeLore(loreForExport(lore, people, { includePrivate })),
        archive: normalizeBundleArchive(archive),
        librarian: normalizeBundleLibrarian(librarian),
        promptBlocks: normalizePromptConfig(promptBlocks),
        ...(shared ? { cast: shared } : {}),
        ...(sharedIdeas ? { ideas: sharedIdeas } : {}),
        ...(includePrivate || includeIdeas ? { includesPrivate: true } : {}),
    };
}

function utf8Length(text) {
    return typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length;
}

/**
 * Reads a bundle (a JSON string or an already parsed object), rejects anything that is not
 * a Story Bundle or is too large, and returns it normalised. Legacy Errata blocks, when the
 * file carries them (`legacyErrata` or `errata`), come back as `legacyErrata`.
 * Throws with a message the writer can act on.
 */
export function parseStoryBundle(raw) {
    let value = raw;
    if (typeof raw === 'string') {
        if (raw.length > MAX_BUNDLE_BYTES || utf8Length(raw) > MAX_BUNDLE_BYTES) throw new Error(TOO_LARGE);
        try {
            value = JSON.parse(raw);
        } catch {
            throw new Error(NOT_A_BUNDLE);
        }
    } else if (isPlain(raw)) {
        let size;
        try {
            size = utf8Length(JSON.stringify(raw));
        } catch {
            throw new Error(NOT_A_BUNDLE);
        }
        if (size > MAX_BUNDLE_BYTES) throw new Error(TOO_LARGE);
    }
    if (!isPlain(value) || value.format !== BUNDLE_FORMAT) throw new Error(NOT_A_BUNDLE);
    const version = Number(value.version);
    if (!Number.isInteger(version) || version < 1) throw new Error(NOT_A_BUNDLE);
    if (version > BUNDLE_VERSION) throw new Error('This Story Bundle comes from a newer version of Meownuscript. Update Neconyan, then import it again.');
    if (Array.isArray(value.archive) && value.archive.length > 200) throw new Error('The archive holds 200 passages.');
    const manuscript = normalizeManuscript(value.manuscript);
    const title = cleanTitle(value.title) || manuscript.title || 'Story';
    const bundle = {
        format: BUNDLE_FORMAT,
        version: BUNDLE_VERSION,
        exportedAt: isoDate(value.exportedAt),
        title,
        manuscript: { ...manuscript, title: manuscript.title || title },
        outline: normalizeOutline(value.outline),
        beats: normalizeBeats(value.beats),
        lore: normalizeLore(value.lore),
        archive: normalizeBundleArchive(value.archive),
        librarian: normalizeBundleLibrarian(value.librarian),
        promptBlocks: normalizePromptConfig(value.promptBlocks),
    };
    const legacy = normalizeLegacyErrata(value.legacyErrata ?? value.errata);
    if (legacy.length) bundle.legacyErrata = legacy;
    const includePrivate = value.includesPrivate === true;
    const cast = castForExport(normaliseCast(value.cast), { includePrivate });
    if (cast) bundle.cast = cast;
    const ideas = ideasForExport(value.ideas, { includePrivate });
    if (ideas) bundle.ideas = ideas;
    if (includePrivate) bundle.includesPrivate = true;
    return bundle;
}

/** What a bundle holds, for the import summary. */
export function bundleSummary(bundle) {
    return {
        title: bundle?.title ?? '',
        words: bundle?.manuscript?.words ?? 0,
        passages: bundle?.manuscript?.passages ?? 0,
        promptBlocks: bundle?.promptBlocks?.customBlocks?.length ?? 0,
        archive: bundle?.archive?.length ?? 0,
        legacyErrata: bundle?.legacyErrata?.length ?? 0,
        lore: bundle?.lore?.length ?? 0,
    };
}

/** The files a zip export holds, as `[name, text]` pairs: the bundle plus Markdown, HTML and plain text copies. */
export function bundleZipEntries(bundle, htmlOptions = {}) {
    const base = safeFileName(bundle?.title);
    const model = bundle?.manuscript ?? { title: base, chapters: [] };
    return [
        [[base, BUNDLE_EXTENSION].join(''), JSON.stringify(bundle, null, 2)],
        [[base, FORMAT_EXTENSIONS.markdown].join(''), toMarkdown(model)],
        [[base, FORMAT_EXTENSIONS.html].join(''), toHtml(model, { ...htmlOptions, title: bundle?.title })],
        [[base, FORMAT_EXTENSIONS.text].join(''), toPlainText(model)],
    ];
}

// ---------------------------------------------------------------- checking an export

function modelPassages(model) {
    return (model?.chapters ?? []).flatMap((chapter) => chapter.scenes ?? [])
        .flatMap((scene) => scene.passages ?? [])
        .map((passage) => String(passage?.text ?? '').replace(/\r\n?/gu, '\n').trim())
        .filter(Boolean);
}

/** The words a reader of an HTML export sees, without the emphasis markers that became tags. */
function htmlProse(html) {
    const main = String(html).slice(String(html).indexOf('<main>'));
    return main.replace(/<[^>]*>/gu, '')
        .replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&#39;/gu, '\'').replace(/&amp;/gu, '&');
}

/**
 * Throws unless what was built holds every passage of the story, in order. `content` is the text of
 * a Markdown, HTML or plain text file, or a parsed Story Bundle.
 */
export function assertExportHolds(model, content, format) {
    const wanted = modelPassages(model);
    const incomplete = () => new Error('The export does not hold the whole story.');
    if (format === 'bundle') {
        const found = modelPassages(content?.manuscript);
        if (content?.manuscript?.passages !== wanted.length || found.length !== wanted.length
            || wanted.some((text, index) => text !== found[index])) throw incomplete();
        return;
    }
    const plain = (text) => (format === 'html' ? text.replace(/[\s*]+/gu, '') : text);
    const haystack = plain(format === 'html' ? htmlProse(content) : String(content ?? '').replace(/\r\n?/gu, '\n'));
    let from = 0;
    for (const passage of wanted) {
        const text = plain(passage);
        const at = haystack.indexOf(text, from);
        if (at < 0) throw incomplete();
        from = at + text.length;
    }
}

// ---------------------------------------------------------------- merging an import

function blockKey(block) {
    return [String(block?.name ?? '').trim().toLowerCase(), String(block?.content ?? '').trim()].join('\u0000');
}

/**
 * Adds a bundle's prompt config to `current` without replacing anything: templates and role
 * overrides only fill gaps (`filled`), blocks already present (same name and text) are left
 * alone, and blocks past the block or size limit are counted as `skipped`.
 */
export function mergePromptConfig(current, incoming) {
    const base = normalizePromptConfig(current);
    const config = normalizePromptConfig(current);
    const source = normalizePromptConfig(incoming);
    let imported = 0;
    let skipped = 0;
    let filled = 0;
    for (const [id, text] of Object.entries(source.templates)) {
        if (Object.hasOwn(config.templates, id)) continue;
        config.templates[id] = text;
        filled++;
    }
    for (const [role, override] of Object.entries(source.roleOverrides)) {
        if (Object.hasOwn(config.roleOverrides, role)) continue;
        config.roleOverrides[role] = override;
        filled++;
    }
    if (promptConfigProblem(config)) {
        // Filling templates must never push the writer's own config over the size limit.
        config.templates = base.templates;
        config.roleOverrides = base.roleOverrides;
        filled = 0;
    }
    const seen = new Set(config.customBlocks.map(blockKey));
    const taken = new Set(config.customBlocks.map((block) => block.id));
    for (const block of source.customBlocks) {
        if (seen.has(blockKey(block))) continue;
        if (config.customBlocks.length >= MAX_CUSTOM_BLOCKS) {
            skipped++;
            continue;
        }
        const id = taken.has(block.id) ? newBlockId(taken) : block.id;
        const next = normalizeBlock({ ...block, id, order: config.customBlocks.length }, config.customBlocks.length);
        config.customBlocks.push(next);
        if (promptConfigProblem(config)) {
            config.customBlocks.pop();
            skipped++;
            continue;
        }
        taken.add(id);
        seen.add(blockKey(next));
        imported++;
    }
    return { config, imported, skipped, filled };
}

/**
 * Adds legacy Errata blocks through importErrataBlocks, then turns every one of them into a
 * switched-off read-only note, so nothing from Errata ever reaches a prompt.
 */
export function mergeLegacyErrata(current, raw) {
    const config = normalizePromptConfig(current);
    const before = new Set(config.customBlocks.map((block) => block.id));
    const result = importErrataBlocks(normalizeLegacyErrata(raw), config.customBlocks);
    if (result.error) return { config, imported: 0, scripts: 0, skipped: 0, error: result.error };
    let skipped = result.skipped;
    const next = {
        ...config,
        customBlocks: result.blocks.map((block, index) => (before.has(block.id)
            ? block
            : normalizeBlock({ ...block, readOnly: true, enabled: false, note: block.note || ERRATA_NOTE }, index))),
    };
    while (promptConfigProblem(next) && next.customBlocks.length > before.size) {
        next.customBlocks = next.customBlocks.slice(0, -1);
        skipped++;
    }
    const imported = next.customBlocks.length - before.size;
    return { config: normalizePromptConfig(next), imported, scripts: Math.min(result.scripts, imported), skipped, error: '' };
}

/** Adds archived passages that are not already in the archive (same id, or the same text from the same place). */
export function mergeArchive(existing, incoming) {
    const list = normalizeArchive(existing).slice();
    const ids = new Set(list.map((entry) => entry.id));
    const texts = new Set(list.map((entry) => [entry.originalIndex, entry.text].join('\u0000')));
    let imported = 0;
    let skipped = 0;
    for (const entry of normalizeBundleArchive(incoming)) {
        const textKey = [entry.originalIndex, entry.text].join('\u0000');
        if (ids.has(entry.id) || texts.has(textKey)) {
            skipped++;
            continue;
        }
        list.push(entry);
        ids.add(entry.id);
        texts.add(textKey);
        imported++;
    }
    return { list, imported, skipped };
}

/**
 * Imports the parts of a bundle the writer ticked into the open chat. Prompt blocks and
 * Errata notes join this chat's prompt blocks (`scope` 'chat', the default with a chat open)
 * or the global ones; archived passages join this chat's archive. The chat and its
 * manuscript are never touched. Returns what came in, what was skipped and any errors.
 */
export async function importFromBundle(bundle, { promptBlocks = false, archive = false, legacyErrata = false, scope = null } = {}) {
    const owner = captureSource(api.ctx());
    const report = {
        promptBlocks: { imported: 0, filled: 0, skipped: 0 },
        archive: { imported: 0, skipped: 0 },
        legacyErrata: { imported: 0, scripts: 0, skipped: 0 },
        errors: [],
    };
    const source = parseStoryBundle(bundle);
    const raw = typeof bundle === 'string' ? JSON.parse(bundle) : bundle;
    if (archive && raw.archive !== undefined && !validArchive(raw.archive)) {
        report.errors.push('The bundle contains invalid or duplicate passages, or exceeds the limit of 200.');
        return report;
    }
    if (promptBlocks || legacyErrata) {
        const target = scope === 'global' || scope === 'chat' ? scope : (api.hasChat?.() ? 'chat' : 'global');
        let config = target === 'chat' ? (chatPromptConfig() ?? globalPromptConfig()) : globalPromptConfig();
        if (promptBlocks) {
            const merged = mergePromptConfig(config, source.promptBlocks);
            report.promptBlocks = { imported: merged.imported, filled: merged.filled, skipped: merged.skipped };
            config = merged.config;
        }
        if (legacyErrata && source.legacyErrata?.length) {
            const merged = mergeLegacyErrata(config, source.legacyErrata);
            if (merged.error) {
                report.errors.push(merged.error);
            } else {
                report.legacyErrata = { imported: merged.imported, scripts: merged.scripts, skipped: merged.skipped };
                config = merged.config;
            }
        }
        if (report.promptBlocks.imported || report.promptBlocks.filled || report.legacyErrata.imported) {
            try {
                await savePromptConfig(config, target);
            } catch (error) {
                console.warn('[Story Studio] Imported prompt blocks not saved', error);
                report.errors.push('The prompt blocks could not be saved, so none were imported.');
                report.promptBlocks.imported = 0;
                report.promptBlocks.filled = 0;
                report.legacyErrata.imported = 0;
                report.legacyErrata.scripts = 0;
            }
        }
    }
    if (archive && source.archive.length) {
        try {
            assertCurrentSource(owner, api.ctx());
            const state = await readArchiveState(owner, true);
            const merged = mergeArchive(state.archive, source.archive);
            report.archive.skipped = merged.skipped;
            if (merged.imported) {
                await replaceArchive(owner, state, merged.list);
                report.archive.imported = merged.imported;
                await setArchivedCount(owner, merged.list.length);
            }
        } catch (error) {
            report.errors.push(error.message);
        }
    }
    assertCurrentSource(owner, api.ctx());
    return report;
}

// ---------------------------------------------------------------- gathering the live story

export async function collectStoryBundle(model, context = api.ctx(), { includePrivate = false, includeIdeas = includePrivate } = {}) {
    const source = captureSource(context);
    const meta = structuredClone(api.getStoryMeta());
    const snapshot = { model: exportModel(context, meta, { title: model?.title }), meta, promptBlocks: structuredClone(activePromptConfig()), cast: structuredClone(normaliseCast(api.getStudioMeta('cast'))) };
    const codex = await import('./codex.js');
    assertCurrentSource(source, api.ctx());
    const [lore, state] = await Promise.all([codex.getLoreEntries(), readArchiveState(source, true)]);
    assertCurrentSource(source, api.ctx());
    return buildStoryBundle({ model: snapshot.model, outline: snapshot.meta.outline, beats: snapshot.meta.beats,
        lore, archive: state.archive, librarian: state.librarian, promptBlocks: snapshot.promptBlocks,
        cast: snapshot.cast, ideas: state.ideas, includePrivate, includeIdeas, meta: { title: model?.title } });
}

/** JSZip ships in public/lib (the host loads it the same way for EPUB files) and sets window.JSZip. */
async function loadJsZip() {
    if (globalThis.JSZip) return globalThis.JSZip;
    try {
        await import('../../../../../lib/jszip.min.js');
    } catch (error) {
        console.warn('[Story Studio] JSZip did not load', error);
    }
    return globalThis.JSZip ?? null;
}

async function zipBlob(entries) {
    const JSZip = await loadJsZip();
    if (!JSZip) throw new Error('JSZip is not available.');
    const zip = new JSZip();
    for (const [name, content] of entries) zip.file(name, content);
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

function saveFile(content, fileName, type) {
    const blob = content instanceof Blob ? content : new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = h('a', '', '', { href: url, download: fileName, hidden: true });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Reads a picked `.neconyan-story.json` or `.zip` file into a parsed bundle. Throws with a readable message. */
export async function readBundleFile(file) {
    if (!file) throw new Error(NOT_A_BUNDLE);
    if (file.size > MAX_BUNDLE_BYTES) throw new Error(TOO_LARGE);
    const zipped = /\.zip$/iu.test(file.name ?? '') || /zip/iu.test(file.type ?? '');
    if (!zipped) return parseStoryBundle(await file.text());
    const JSZip = await loadJsZip();
    if (!JSZip) throw new Error('Zip files cannot be read here. Choose the .neconyan-story.json file instead.');
    const zip = await JSZip.loadAsync(file);
    const files = Object.values(zip.files).filter((entry) => !entry.dir);
    const entry = files.find((item) => item.name.toLowerCase().endsWith(BUNDLE_EXTENSION)) ?? files.find((item) => /\.json$/iu.test(item.name));
    if (!entry) throw new Error('That zip holds no Story Bundle.');
    if (Number(entry._data?.uncompressedSize) > MAX_BUNDLE_BYTES) throw new Error(TOO_LARGE);
    return parseStoryBundle(await entry.async('string'));
}

// ---------------------------------------------------------------- the dialog

let openPopup = null;
let toneMedia = null;

function currentTone() {
    const marked = document.documentElement.dataset.sbSurfaceTone;
    if (marked === 'dark' || marked === 'light') return marked;
    toneMedia ??= globalThis.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
    return toneMedia?.matches ? 'dark' : 'light';
}

/** Keys typed in the dialog stay in the dialog, so host shortcuts never fire behind it. */
function stopKeys(event) {
    event.stopPropagation();
}

function countLabel(count, one, many) {
    const value = Number(count) || 0;
    return value === 1 ? one : [value.toLocaleString(), many].join(' ');
}

function modelSummary(model) {
    const chapters = model.chapters.filter((chapter) => chapter.title).length;
    const scenes = model.chapters.reduce((total, chapter) => total + chapter.scenes.filter((scene) => scene.title).length, 0);
    return [
        chapters ? countLabel(chapters, '1 chapter', 'chapters') : '',
        scenes ? countLabel(scenes, '1 scene', 'scenes') : '',
        countLabel(model.words, '1 word', 'words'),
    ].filter(Boolean).join(' \u00b7 ');
}

function radioGroup(name, legend, options, value, onChange) {
    const group = h('fieldset', 'sbstory-export-group', '', { 'data-sbstory-group': name });
    group.append(h('legend', 'sbstory-export-legend', legend));
    const row = h('div', 'sbstory-export-options');
    for (const option of options) {
        const input = h('input', 'sbstory-export-radio', '', {
            type: 'radio',
            name: ['sbstory-export', name].join('-'),
            value: option.id,
            checked: option.id === value,
        });
        input.addEventListener('change', () => {
            if (input.checked) onChange(option.id);
        });
        const text = h('span', 'sbstory-export-option-text');
        text.append(h('span', 'sbstory-export-option-name', option.name));
        if (option.hint) text.append(h('span', 'sbstory-export-option-hint', option.hint));
        const label = h('label', 'sbstory-export-option', '', { 'data-sbstory-option': option.id });
        label.append(input, text);
        row.append(label);
    }
    group.append(row);
    return group;
}

function paperField(current, value, onChange) {
    const field = h('label', 'sbstory-export-field');
    field.append(h('span', 'sbstory-export-field-label', 'Paper'));
    const select = h('select', 'text_pole sbstory-export-select', '', { name: 'sbstory-export-paper' });
    select.append(h('option', '', `Follow the Studio (${current.name})`, { value: 'current' }));
    for (const tone of ['light', 'dark']) {
        const group = h('optgroup', '', '', { label: tone === 'light' ? 'Light papers' : 'Dark papers' });
        for (const paper of Object.values(PAPERS).filter((item) => item.tone === tone)) {
            group.append(h('option', '', paper.name, { value: paper.id }));
        }
        select.append(group);
    }
    select.value = value;
    select.addEventListener('change', () => onChange(select.value));
    field.append(select);
    return field;
}

function checkboxRow(name, text) {
    const input = h('input', 'sbstory-export-check', '', { type: 'checkbox', name: ['sbstory-import', name].join('-'), disabled: true });
    const label = h('label', 'sbstory-export-option', '', { 'data-sbstory-import': name });
    const caption = h('span', 'sbstory-export-option-text');
    const count = h('span', 'sbstory-export-option-hint', '', { 'data-i18n-ignore': true });
    caption.append(h('span', 'sbstory-export-option-name', text), count);
    label.append(input, caption);
    return { label, input, count };
}

function importReportText(report) {
    const parts = [];
    if (report.promptBlocks.imported) parts.push(countLabel(report.promptBlocks.imported, '1 prompt block added.', 'prompt blocks added.'));
    if (report.promptBlocks.filled) parts.push(countLabel(report.promptBlocks.filled, '1 prompt template added.', 'prompt templates added.'));
    if (report.legacyErrata.imported) parts.push(countLabel(report.legacyErrata.imported, '1 Errata note added.', 'Errata notes added.'));
    if (report.archive.imported) parts.push(countLabel(report.archive.imported, '1 archived passage added.', 'archived passages added.'));
    const skipped = report.promptBlocks.skipped + report.legacyErrata.skipped + report.archive.skipped;
    if (skipped) parts.push(countLabel(skipped, '1 item was already here or did not fit.', 'items were already here or did not fit.'));
    if (!parts.length && !report.errors.length) parts.push('Nothing new to import.');
    return [...parts, ...report.errors].join(' ');
}

function importSection() {
    const owner = captureSource(api.ctx());
    const section = h('details', 'sbstory-export-import');
    section.append(h('summary', 'sbstory-export-import-summary', 'Import a Story Bundle'));
    const body = h('div', 'sbstory-export-import-body');
    body.append(h('p', 'sbstory-export-note', 'Adds the parts you tick to this chat. The manuscript is never replaced.'));
    const file = h('input', 'sbstory-export-file', '', {
        type: 'file',
        accept: '.json,.zip,application/json,application/zip',
        hidden: true,
        'aria-hidden': 'true',
        tabindex: '-1',
    });
    const picked = h('p', 'sbstory-export-picked', 'No bundle chosen.', { 'aria-live': 'polite' });
    const rows = {
        promptBlocks: checkboxRow('promptBlocks', 'Prompt blocks'),
        archive: checkboxRow('archive', 'Archived passages'),
        legacyErrata: checkboxRow('legacyErrata', 'Errata prompt blocks, as read-only notes'),
    };
    const parts = h('fieldset', 'sbstory-export-group', '', { 'data-sbstory-group': 'import' });
    parts.append(h('legend', 'sbstory-export-legend', 'Add to this chat'));
    const list = h('div', 'sbstory-export-options sbstory-export-options-stack');
    list.append(...Object.values(rows).map((row) => row.label));
    parts.append(list);
    const status = h('p', 'sbstory-export-status', '', { role: 'status' });
    let bundle = null;
    let running = false;
    const run = button('Import', {
        title: 'Add the ticked parts of the bundle to this chat',
        className: 'sbstory-export-import-run',
        disabled: true,
    });
    const refreshRun = () => {
        run.disabled = running || !bundle || !Object.values(rows).some((row) => row.input.checked && !row.input.disabled);
    };
    run.addEventListener('click', async () => {
        if (!bundle || running) return;
        const wanted = Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, row.input.checked && !row.input.disabled]));
        if (!Object.values(wanted).some(Boolean)) return;
        running = true;
        refreshRun();
        status.textContent = 'Importing...';
        try {
            assertCurrentSource(owner, api.ctx());
            const report = await importFromBundle(bundle, wanted);
            assertCurrentSource(owner, api.ctx());
            const message = importReportText(report);
            status.textContent = message;
            api.toast(report.errors.length ? 'warning' : 'success', message);
        } catch (error) {
            if (!sourceIsCurrent(owner, api.ctx())) return;
            console.error('[Story Studio] Import failed', error);
            status.textContent = error?.message || 'The import did not finish.';
            api.toast('error', 'The import did not finish.');
        } finally {
            running = false;
            refreshRun();
        }
    });
    for (const row of Object.values(rows)) row.input.addEventListener('change', refreshRun);
    const choose = button('Choose a bundle', {
        title: 'Pick a .neconyan-story.json or .zip file',
        className: 'sbstory-export-choose',
        onClick: () => file.click(),
    });
    file.addEventListener('change', async () => {
        const chosen = file.files?.[0];
        file.value = '';
        if (!chosen) return;
        bundle = null;
        status.textContent = '';
        picked.textContent = 'Reading the bundle...';
        try {
            const read = await readBundleFile(chosen);
            if (!sourceIsCurrent(owner, api.ctx())) return;
            bundle = read;
        } catch (error) {
            picked.textContent = error?.message || NOT_A_BUNDLE;
            for (const row of Object.values(rows)) {
                row.input.checked = false;
                row.input.disabled = true;
                row.count.textContent = '';
            }
            refreshRun();
            return;
        }
        const summary = bundleSummary(bundle);
        picked.replaceChildren(
            h('strong', 'sbstory-export-picked-title', summary.title, { 'data-i18n-ignore': true }),
            h('span', 'sbstory-export-picked-meta', countLabel(summary.words, '1 word', 'words')),
        );
        const counts = { promptBlocks: summary.promptBlocks, archive: summary.archive, legacyErrata: summary.legacyErrata };
        for (const [key, row] of Object.entries(rows)) {
            const available = counts[key] > 0;
            row.input.disabled = !available;
            row.input.checked = available && key !== 'legacyErrata';
            row.count.textContent = available ? `(${counts[key]})` : '';
        }
        refreshRun();
    });
    const actions = h('div', 'sbstory-export-import-actions');
    actions.append(choose, run);
    body.append(file, actions, picked, parts, status);
    section.append(body);
    return section;
}

/** Opens the Export window. Resolves with the popup once it closes (null when it could not open). */
export async function openExportDialog() {
    if (openPopup) return openPopup;
    const context = api.ctx();
    const owner = captureSource(context);
    if (typeof context?.Popup !== 'function') {
        api.toast('error', 'The export window could not open.');
        return null;
    }
    const settings = api.getSettings();
    const meta = api.getStoryMeta();
    const current = resolvePaper({ settings, override: meta.paper, tone: currentTone() });
    const state = {
        format: 'markdown',
        packaging: 'json',
        paper: 'current',
        typeface: settings.serif ? 'serif' : 'sans',
        title: defaultStoryTitle(context),
        includePrivate: false,
    };
    let model = exportModel(context, meta, { title: state.title });

    const content = h('div', 'sbstory-dialog-content sbstory-export-content');
    const header = h('div', 'sbstory-dialog-header sbstory-export-header');
    const titleWrap = h('div', 'sbstory-dialog-title-wrap');
    titleWrap.append(h('i', 'fa-solid fa-file-export', '', { 'aria-hidden': 'true' }), h('h3', 'sbstory-export-heading', 'Export story', { id: 'sbstory-export-heading' }));
    const close = h('button', 'menu_button sbstory-dialog-btn fa-solid fa-xmark', '', { type: 'button', title: 'Close', 'aria-label': 'Close export' });
    header.append(titleWrap, close);

    const body = h('div', 'sbstory-dialog-body sbstory-export-body');
    const summary = h('p', 'sbstory-export-summary', model.passages ? modelSummary(model) : 'Nothing to export yet. Write a passage first.');

    const titleField = h('label', 'sbstory-export-field');
    const titleInput = h('input', 'text_pole sbstory-export-input', '', { type: 'text', name: 'sbstory-export-title', maxlength: String(LIMITS.title), autocomplete: 'off' });
    titleInput.value = state.title;
    titleField.append(h('span', 'sbstory-export-field-label', 'Title'), titleInput);

    const formats = radioGroup('format', 'Format', [
        { id: 'markdown', name: 'Markdown', hint: 'For editors and notes apps' },
        { id: 'html', name: 'HTML', hint: 'A web page on your paper' },
        { id: 'text', name: 'Plain text', hint: 'Prose and headings only' },
        { id: 'bundle', name: 'Story Bundle', hint: 'Prose, outline, beats, cast, chosen ideas, lore, archive and prompt blocks' },
    ], state.format, (value) => {
        state.format = value;
        refresh();
    });
    const packaging = radioGroup('packaging', 'Save the bundle as', [
        { id: 'json', name: 'Bundle file', hint: 'One .neconyan-story.json file' },
        { id: 'zip', name: 'Zip archive', hint: 'The bundle plus Markdown, HTML and plain text copies' },
    ], state.packaging, (value) => {
        state.packaging = value;
        refresh();
    });

    // Off every time the window opens: sharing a writer's private notes is a choice for this one file.
    const holdsPrivate = hasPrivateParts(normaliseCast(api.getStudioMeta('cast')));
    const privacy = h('div', 'sbstory-export-group sbstory-export-private');
    const privacyNote = h('p', 'sbstory-export-note', '', { id: 'sbstory-export-private-note', role: 'status' });
    const privacyRow = h('label', 'sbstory-export-option');
    const privacyTick = h('input', 'sbstory-export-check', '', { type: 'checkbox', name: 'sbstory-export-private', 'aria-describedby': 'sbstory-export-private-note' });
    const privacyText = h('span', 'sbstory-export-option-text');
    const privacyName = h('span', 'sbstory-export-option-name');
    privacyText.append(privacyName);
    let holdsIdeas = false;
    privacyRow.append(privacyTick, privacyText);
    privacy.append(privacyNote, privacyRow);
    privacyTick.addEventListener('change', () => {
        state.includePrivate = privacyTick.checked;
        refresh();
    });

    const pageStyle = h('fieldset', 'sbstory-export-group', '', { 'data-sbstory-group': 'page' });
    pageStyle.append(
        h('legend', 'sbstory-export-legend', 'Page style'),
        paperField(current, state.paper, (value) => {
            state.paper = value;
        }),
        radioGroup('typeface', 'Typeface', [
            { id: 'serif', name: 'Serif' },
            { id: 'sans', name: 'Sans' },
        ], state.typeface, (value) => {
            state.typeface = value;
        }),
    );

    const fileRow = h('p', 'sbstory-export-filename');
    const fileName = h('code', 'sbstory-export-filename-value', '', { 'data-i18n-ignore': true });
    fileRow.append(h('span', 'sbstory-export-field-label', 'File name'), fileName);
    const status = h('p', 'sbstory-export-status', '', { role: 'status' });

    body.append(summary, titleField, formats, packaging, privacy, pageStyle, fileRow, status, importSection());

    const footer = h('div', 'sbstory-export-footer');
    const cancel = button('Cancel', { title: 'Close without exporting', className: 'sbstory-export-cancel' });
    const exportButton = button('Export', { title: 'Download the story in the chosen format', className: 'sbstory-export-primary' });
    footer.append(cancel, exportButton);
    content.append(header, body, footer);

    const popup = new context.Popup(content, context.POPUP_TYPE.DISPLAY, '', { leftAlign: true });
    openPopup = popup;
    popup.dlg.id = 'sbstory-export-dialog';
    popup.dlg.classList.add('sbstory-dialog', 'sbstory-export');
    popup.dlg.setAttribute('aria-labelledby', 'sbstory-export-heading');
    popup.dlg.addEventListener('keydown', stopKeys);
    if (popup.closeButton) popup.closeButton.style.display = 'none';

    let busy = false;
    function refresh() {
        const zip = state.format === 'bundle' && state.packaging === 'zip';
        packaging.hidden = state.format !== 'bundle';
        privacy.hidden = state.format !== 'bundle' || !(holdsPrivate || holdsIdeas);
        const [name, left] = !holdsIdeas
            ? ['Include private notes and people switched Off', 'Private notes and people switched Off are left out of this file.']
            : holdsPrivate
                ? ['Include private notes, people switched Off and ideas you haven\'t chosen', 'Private notes, people switched Off and ideas you haven\'t chosen are left out of this file.']
                : ['Include ideas you haven\'t chosen', 'Ideas you haven\'t chosen are left out of this file.'];
        if (privacyName.textContent !== name) privacyName.textContent = name;
        const warning = state.includePrivate ? 'Anyone you give this file to can read them.' : left;
        if (privacyNote.textContent !== warning) privacyNote.textContent = warning;
        pageStyle.hidden = !(state.format === 'html' || zip);
        fileName.textContent = exportFileName(state.title, zip ? 'zip' : state.format);
        exportButton.disabled = busy || !model.passages;
    }

    titleInput.addEventListener('input', () => {
        state.title = cleanTitle(titleInput.value) || defaultStoryTitle(api.ctx());
        refresh();
    });

    const htmlOptions = () => ({
        paper: state.paper === 'current' ? current : state.paper,
        font: state.typeface,
        width: settings.width,
        lineHeight: settings.lineHeight,
        paragraph: settings.paragraph,
        lang: String(api.ctx()?.getCurrentLocale?.() ?? 'en'),
        title: state.title,
    });

    exportButton.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        refresh();
        status.textContent = 'Preparing the export...';
        try {
            assertCurrentSource(owner, api.ctx());
            model = exportModel(api.ctx(), api.getStoryMeta(), { title: state.title });
            if (!model.passages) {
                status.textContent = 'Nothing to export yet. Write a passage first.';
                return;
            }
            const saveText = (content, type) => {
                assertExportHolds(model, content, state.format);
                saveFile(content, exportFileName(state.title, state.format), type);
            };
            if (state.format === 'markdown') saveText(toMarkdown(model), 'text/markdown;charset=utf-8');
            if (state.format === 'html') saveText(toHtml(model, htmlOptions()), 'text/html;charset=utf-8');
            if (state.format === 'text') saveText(toPlainText(model), 'text/plain;charset=utf-8');
            if (state.format === 'bundle') {
                status.textContent = 'Gathering the outline, lore and archive...';
                const bundle = await collectStoryBundle(model, api.ctx(), { includePrivate: holdsPrivate && state.includePrivate, includeIdeas: holdsIdeas && state.includePrivate });
                assertCurrentSource(owner, api.ctx());
                const json = JSON.stringify(bundle, null, 2);
                assertExportHolds(model, parseStoryBundle(json), 'bundle');
                if (state.packaging === 'zip') {
                    try {
                        const blob = await zipBlob(bundleZipEntries(bundle, htmlOptions()));
                        const zipName = exportFileName(state.title, 'zip');
                        assertExportHolds(model, await readBundleFile(new File([blob], zipName, { type: 'application/zip' })), 'bundle');
                        assertCurrentSource(owner, api.ctx());
                        saveFile(blob, zipName, 'application/zip');
                    } catch (error) {
                        assertCurrentSource(owner, api.ctx());
                        console.warn('[Story Studio] Zip export failed', error);
                        api.toast('warning', 'The zip could not be built, so the bundle was saved as a .neconyan-story.json file.');
                        saveFile(json, exportFileName(state.title, 'bundle'), 'application/json');
                    }
                } else {
                    saveFile(json, exportFileName(state.title, 'bundle'), 'application/json');
                }
            }
            status.textContent = '';
            api.toast('success', 'Export ready - check your downloads.');
            void popup.completeAffirmative();
        } catch (error) {
            console.error('[Story Studio] Export failed', error);
            status.textContent = 'The export did not finish. Try again.';
            api.toast('error', 'The export did not finish.');
        } finally {
            busy = false;
            refresh();
        }
    });
    cancel.addEventListener('click', () => void popup.completeCancelled());
    close.addEventListener('click', () => void popup.completeCancelled());
    popup.dlg.addEventListener('click', (event) => {
        if (event.target !== popup.dlg) return;
        const rect = popup.dlg.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
            void popup.completeCancelled();
        }
    });

    refresh();
    void import('./ideas.js').then(({ loadIdeas }) => loadIdeas()).then((ideas) => {
        if (openPopup !== popup || !hasUnchosenIdeas(ideas)) return;
        // The tick now covers more than it did, so an earlier press no longer counts.
        holdsIdeas = true;
        state.includePrivate = privacyTick.checked = false;
        refresh();
    }).catch((error) => console.warn('[Story Studio] The ideas could not be read for the export', error));
    const shown = popup.show();
    (model.passages ? exportButton : titleInput).focus({ preventScroll: true });
    try {
        await shown;
    } finally {
        if (openPopup === popup) openPopup = null;
    }
    return popup;
}
