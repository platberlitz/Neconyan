'use strict';
/* global globalThis */

import { storySidecarFixture } from './story-studio-repair-state-fixture.js';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    BUNDLE_EXTENSION,
    BUNDLE_FORMAT,
    BUNDLE_VERSION,
    MAX_BUNDLE_BYTES,
    assertExportHolds,
    buildStoryBundle,
    bundleSummary,
    bundleZipEntries,
    exportFileName,
    exportFont,
    exportModel,
    exportPalette,
    importFromBundle,
    mergeArchive,
    mergeLegacyErrata,
    mergePromptConfig,
    normalizeBundleLibrarian,
    parseStoryBundle,
    safeFileName,
    sectionText,
    toHtml,
    toMarkdown,
    toPlainText,
    defaultStoryTitle,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/export.js';
import { buildManuscript } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';
import { FONT_STACKS, PAPERS, contrast } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/papers.js';
import { makeArchiveEntry, resetArchiveCache, sidecarIdentity } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/archive.js';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const source = relative => readFileSync(fileURLToPath(new URL(relative, extensionRoot)), 'utf8');

const compacted = (mes) => ({ mes, is_system: true, extra: { mewmoryKeepHidden: true } });

function storyChat() {
    return [
        compacted('The lighthouse stood dark.'),
        { mes: 'Story Mode is on for this chat.', is_system: true },
        { mes: 'Mara climbed the stairs and', is_user: true },
        { mes: 'found the lamp room locked.', is_user: false },
        { mes: '   ', is_user: false },
        { mes: 'Morning came grey.', is_user: false },
        { mes: 'The gulls *screamed*.', is_user: false },
    ];
}

const storyOutline = () => [
    { id: 'ch-night', kind: 'chapter', anchor: 0, title: 'Night', parent: null, rev: '' },
    { id: 'sc-stairs', kind: 'scene', anchor: 2, title: 'The Stairs', parent: 'ch-night', rev: '' },
    { id: 'ch-morning', kind: 'chapter', anchor: 5, title: 'Morning', parent: null, rev: '' },
];

let context;
let fetchCalls;
let fetchReplies;
let sidecar;

function installContext(overrides = {}) {
    context = {
        chat: storyChat(),
        chatMetadata: { story_mode: { outline: storyOutline(), beats: [] } },
        characters: [{ avatar: 'mara.png' }],
        characterId: 0,
        groupId: null,
        name2: 'Mara',
        currentUserHandle: 'owner',
        chatId: 'Mara - 2026-12-06',
        getCurrentChatId: () => context.chatId,
        extensionSettings: {},
        saveSettingsDebounced: jest.fn(),
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        saveChat: jest.fn(async () => {}),
        saveMetadata: jest.fn(async () => true),
        ...overrides,
    };
    globalThis.SillyTavern = { getContext: () => context };
}

function reply(status, data) {
    return { ok: status >= 200 && status < 300, status, json: async () => data };
}

beforeEach(() => {
    sidecar = storySidecarFixture();
    fetchCalls = [];
    fetchReplies = [];
    globalThis.fetch = jest.fn(async (url, init) => {
        fetchCalls.push({ url, body: JSON.parse(init?.body ?? '{}') });
        const next = fetchReplies.shift();
        return typeof next === 'function' ? next(url, init) : (next ?? sidecar.send(url, init));
    });
    installContext();
    resetArchiveCache();
});

afterEach(() => {
    delete globalThis.SillyTavern;
    delete globalThis.fetch;
});

describe('Story Studio export model', () => {
    it('orders chapters, scenes and passages from the outline, keeping compacted prose and leaving notes out', () => {
        const model = exportModel(context, { outline: storyOutline() });
        expect(model.title).toBe('Mara');
        expect(model.passages).toBe(5);
        expect(model.chapters.map(chapter => [chapter.id, chapter.title, chapter.scenes.map(scene => [scene.id, scene.title, scene.passages.map(passage => passage.index)])])).toEqual([
            ['ch-night', 'Night', [[null, '', [0]], ['sc-stairs', 'The Stairs', [2, 3]]]],
            ['ch-morning', 'Morning', [[null, '', [5, 6]]]],
        ]);
        expect(model.chapters[0].scenes[0].passages[0]).toEqual({ index: 0, text: 'The lighthouse stood dark.', joined: false, compacted: true });
        expect(model.chapters[0].scenes[1].passages[1].joined).toBe(true);
        expect(JSON.stringify(model)).not.toContain('Story Mode is on');
        expect(model.words).toBe(model.chapters.reduce((total, chapter) => total + chapter.words, 0));
        expect(model.chapters[0].words).toBe(4 + 5 + 5);
    });

    it('joins passages exactly as the manuscript does and starts a new paragraph at a heading', () => {
        const chat = [{ mes: 'She turned and' }, { mes: 'walked away.' }, { mes: 'Rain fell.' }, compacted('It went on and'), { mes: 'on.' }];
        const flat = exportModel({ chat, name2: 'Ren' }, { outline: [] });
        expect(flat.chapters).toHaveLength(1);
        expect(flat.chapters[0].title).toBe('');
        expect(sectionText(flat.chapters[0].scenes[0].passages)).toBe(buildManuscript(chat));
        const split = exportModel({ chat }, { outline: [{ id: 'c2', kind: 'chapter', anchor: 1, title: 'Two' }] });
        expect(split.chapters.map(chapter => sectionText(chapter.scenes[0].passages))).toEqual(['She turned and', 'walked away.\n\nRain fell.\n\nIt went on and on.']);
    });

    it('takes the title from the options, the group or the character, and drops empty sections', () => {
        expect(exportModel(context, {}, { title: '  The  Keeper  ' }).title).toBe('The Keeper');
        expect(exportModel({ chat: [], groupId: 3, groups: [{ id: 3, name: 'Crew' }] }, {}).title).toBe('Crew');
        expect(exportModel({ chat: [] }, {}).title).toBe('Story');
        const empty = exportModel({ chat: [{ mes: 'Note', is_system: true }] }, { outline: [{ id: 'c', kind: 'chapter', anchor: 0, title: 'Empty' }] });
        expect(empty.chapters).toEqual([]);
        expect(empty.passages).toBe(0);
    });
});

describe('Story Studio export formats', () => {
    it('writes Markdown with title, chapter and scene headings in reading order', () => {
        const markdown = toMarkdown(exportModel(context, { outline: storyOutline() }, { title: 'The *Keeper* #1' }));
        expect(markdown).toBe([
            '# The \\*Keeper\\* \\#1',
            '## Night',
            'The lighthouse stood dark.',
            '### The Stairs',
            'Mara climbed the stairs and found the lamp room locked.',
            '## Morning',
            'Morning came grey.\n\nThe gulls *screamed*.',
        ].join('\n\n') + '\n');
    });

    it('writes plain text with the headings on their own lines and the prose untouched', () => {
        const text = toPlainText(exportModel(context, { outline: storyOutline() }, { title: 'The Keeper' }));
        expect(text).toBe('The Keeper\n\n\nNight\n\nThe lighthouse stood dark.\n\nThe Stairs\n\nMara climbed the stairs and found the lamp room locked.\n\n\nMorning\n\nMorning came grey.\n\nThe gulls *screamed*.\n');
        expect(toPlainText({ title: '', chapters: [] })).toBe('');
    });

    it('escapes every piece of text in the HTML page and loads nothing from outside', () => {
        installContext({
            chat: [{ mes: '<img src=x onerror="alert(1)"> & "quotes" \'single\'\nsecond line' }],
            chatMetadata: { story_mode: { outline: [{ id: 'c', kind: 'chapter', anchor: 0, title: '</h2><script>alert(2)</script>' }] } },
        });
        const model = exportModel(context, { outline: context.chatMetadata.story_mode.outline }, { title: '<script>alert("t")</script>' });
        const html = toHtml(model, { paper: 'cotton', font: 'serif', lang: 'en"><script>' });
        expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
        expect(html).not.toMatch(/<(?:script|img|link|iframe|object|embed|svg)\b|url\(|@import/iu);
        expect(html).not.toMatch(/<[^>]*\s(?:src|href|on\w+)=/iu);
        expect(html).toContain('<title>&lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;</title>');
        expect(html).toContain('<h2>&lt;/h2&gt;&lt;script&gt;alert(2)&lt;/script&gt;</h2>');
        expect(html).toContain('<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;quotes&quot; &#39;single&#39;<br>\nsecond line</p>');
        expect(html).toContain('<html lang="en">');
    });

    it('paints the chosen paper and typeface, with readable ink on every stock', () => {
        const model = exportModel(context, { outline: storyOutline() }, { title: 'The Keeper' });
        const dark = toHtml(model, { paper: 'midnight', font: 'serif', paragraph: 'indent' });
        expect(dark).toContain(`background: ${PAPERS.midnight.sheet}`);
        expect(dark).toContain(`color: ${PAPERS.midnight.ink}`);
        expect(dark).toContain('color-scheme: dark');
        expect(dark).toContain(FONT_STACKS['book-serif'].stack);
        expect(dark).toContain('p + p { text-indent: 1.5em; }');
        expect(dark).toContain('<em>screamed</em>');
        const light = toHtml(model, { paper: { ...PAPERS.sage, mode: 'auto' }, font: 'sans' });
        expect(light).toContain(`background: ${PAPERS.sage.sheet}`);
        expect(light).toContain('color-scheme: light');
        expect(light).toContain(FONT_STACKS['plain-sans'].stack);
        expect(light).not.toContain(FONT_STACKS['book-serif'].stack);
        expect(exportPalette({ id: 'linen', ink: 'red; } body { background: url(x)', sheet: '#ffffff' })).toMatchObject({ ink: PAPERS.linen.ink, sheet: '#ffffff' });
        expect(exportPalette('nonsense')).toBe(PAPERS.parchment);
        expect(exportFont('typewriter-mono')).toBe(FONT_STACKS['typewriter-mono']);
        expect(exportFont('comic')).toBe(FONT_STACKS['plain-sans']);
        for (const paper of Object.values(PAPERS)) {
            expect(contrast(paper.ink, paper.sheet)).toBeGreaterThanOrEqual(4.5);
            expect(contrast(paper.muted, paper.sheet)).toBeGreaterThanOrEqual(4.5);
        }
    });

    it('builds safe file names from the title', () => {
        expect(safeFileName('  ../Mara: the *Keeper*? <draft>|  ')).toBe('Mara the Keeper draft');
        expect(safeFileName('...')).toBe('Story');
        expect(safeFileName('a'.repeat(200))).toHaveLength(80);
        expect(exportFileName('The Keeper', 'markdown')).toBe('The Keeper.md');
        expect(exportFileName('The Keeper', 'html')).toBe('The Keeper.html');
        expect(exportFileName('The Keeper', 'text')).toBe('The Keeper.txt');
        expect(exportFileName('The Keeper', 'bundle')).toBe('The Keeper.neconyan-story.json');
        expect(exportFileName('The Keeper', 'zip')).toBe('The Keeper.zip');
    });
});

function fullBundle() {
    const model = exportModel(context, { outline: storyOutline() }, { title: 'The Keeper' });
    return buildStoryBundle({
        model,
        outline: storyOutline(),
        beats: [{ id: 'beat-1', anchor: 3, text: 'Mara forces the door.', length: 'short', status: 'pending', written: null }],
        lore: [{ uid: 4, world: 'Coast', comment: 'Lighthouse', key: ['lamp', 'tower'], keysecondary: [], content: 'A stone tower.', disable: false, constant: true, extra: { secret: 1 } }],
        archive: [makeArchiveEntry(storyChat(), 5, { id: 'arc-1', reason: 'Too slow', chapterTitle: 'Morning', at: '2026-12-06T00:00:00.000Z' })],
        librarian: { contradictions: [{ id: 'c1', description: 'The lamp was lit before.', createdAt: 5 }], timelineEvents: [{ id: 't1', event: 'Mara climbs', mesId: 2 }] },
        promptBlocks: { customBlocks: [{ id: 'tone', name: 'Tone', content: 'Keep it quiet.' }] },
        meta: { exportedAt: '2026-12-06T10:00:00.000Z' },
    });
}

describe('Story Bundle', () => {
    it('holds the whole story and survives a round trip through JSON', () => {
        const bundle = fullBundle();
        expect(Object.keys(bundle)).toEqual(['format', 'version', 'exportedAt', 'title', 'manuscript', 'outline', 'beats', 'lore', 'archive', 'librarian', 'promptBlocks']);
        expect(bundle).toMatchObject({ format: BUNDLE_FORMAT, version: BUNDLE_VERSION, exportedAt: '2026-12-06T10:00:00.000Z', title: 'The Keeper' });
        expect(bundle.manuscript.passages).toBe(5);
        expect(bundle.lore).toEqual([{ uid: 4, world: 'Coast', title: 'Lighthouse', keys: ['lamp', 'tower'], secondaryKeys: [], content: 'A stone tower.', disabled: false, constant: true }]);
        expect(bundle.archive[0]).toMatchObject({ id: 'arc-1', text: 'Morning came grey.', reason: 'Too slow' });
        expect(bundle.librarian.timelineEvents.map(event => event.event)).toEqual(['Mara climbs']);
        expect(bundle.promptBlocks.customBlocks.map(block => block.name)).toEqual(['Tone']);
        const parsed = parseStoryBundle(JSON.stringify(bundle));
        expect(parsed).toEqual(bundle);
        expect(parseStoryBundle(parsed)).toEqual(bundle);
        expect(toMarkdown(parsed.manuscript)).toBe(toMarkdown(exportModel(context, { outline: storyOutline() }, { title: 'The Keeper' })));
        expect(bundleSummary(parsed)).toMatchObject({ title: 'The Keeper', passages: 5, promptBlocks: 1, archive: 1, legacyErrata: 0, lore: 1 });
        expect(bundleZipEntries(parsed).map(([name]) => name)).toEqual(['The Keeper.neconyan-story.json', 'The Keeper.md', 'The Keeper.html', 'The Keeper.txt']);
        expect(BUNDLE_EXTENSION).toBe('.neconyan-story.json');
    });

    it('leaves Private notes and people switched Off out unless the writer asks for them', () => {
        const cast = {
            version: 1,
            story: 'chat-1',
            people: [
                { id: 'p_mara', name: 'Mara', aliases: [], role: 'Ferrywoman', secret: 'She sank the boat.', privateNotes: 'PRIVATE-SENTINEL', presence: 'mentioned', loreUid: 4 },
                { id: 'p_tom', name: 'Tom Hidden', aliases: [], role: 'OFF-SENTINEL', presence: 'off', loreUid: 5 },
            ],
        };
        const parts = {
            model: exportModel(context, { outline: storyOutline() }, { title: 'The Keeper' }),
            lore: [
                { uid: 4, world: 'Coast', comment: 'Mara', key: ['Mara'], content: 'Ferrywoman', sbstoryCast: 'p_mara' },
                { uid: 5, world: 'Coast', comment: 'Tom Hidden', key: ['Tom Hidden'], content: 'OFF-SENTINEL', disable: true, sbstoryCast: 'p_tom' },
            ],
            cast,
        };
        const shared = buildStoryBundle(parts);
        const file = JSON.stringify(shared);
        for (const hidden of ['PRIVATE-SENTINEL', 'OFF-SENTINEL', 'Tom Hidden']) expect(file).not.toContain(hidden);
        expect(shared.cast.people.map(person => person.name)).toEqual(['Mara']);
        expect(shared.cast.people[0].secret).toBe('She sank the boat.');
        expect(shared).not.toHaveProperty('includesPrivate');

        const full = buildStoryBundle({ ...parts, includePrivate: true });
        expect(full.includesPrivate).toBe(true);
        for (const kept of ['PRIVATE-SENTINEL', 'OFF-SENTINEL', 'Tom Hidden']) expect(JSON.stringify(full)).toContain(kept);
        expect(parseStoryBundle(JSON.stringify(full)).cast).toEqual(full.cast);

        // A file that carries private parts without saying so is read without them.
        const { includesPrivate, ...unmarked } = full;
        expect(includesPrivate).toBe(true);
        const read = JSON.stringify(parseStoryBundle(unmarked).cast);
        for (const hidden of ['PRIVATE-SENTINEL', 'OFF-SENTINEL', 'Tom Hidden']) expect(read).not.toContain(hidden);

        for (const write of [toMarkdown, toHtml, toPlainText]) {
            const prose = write(full.manuscript);
            for (const hidden of ['PRIVATE-SENTINEL', 'OFF-SENTINEL', 'Tom Hidden', 'She sank the boat.']) expect(prose).not.toContain(hidden);
        }
    });

    it('shares chosen ideas only, unless the writer asks for the rest', () => {
        const idea = (id, status, extra = {}) => ({ id, status, title: `${status.toUpperCase()}-SENTINEL`, text: 'A turn', ...extra });
        const ideas = { version: 1, items: [idea('a', 'open'), idea('b', 'chosen', { kind: 'development', parentId: 'a', topic: 'premise' }), idea('c', 'discarded')] };
        const parts = { model: exportModel(context, { outline: storyOutline() }, { title: 'The Keeper' }), ideas };
        const shared = buildStoryBundle(parts);
        expect(shared.ideas.items.map(item => item.id)).toEqual(['b']);
        expect(shared.ideas.items[0]).toMatchObject({ topic: 'premise', parentId: null });
        expect(JSON.stringify(shared)).not.toMatch(/OPEN-SENTINEL|DISCARDED-SENTINEL/);
        expect(shared).not.toHaveProperty('includesPrivate');
        expect(parseStoryBundle(JSON.stringify(shared))).toEqual(shared);
        expect(buildStoryBundle({ ...parts, ideas: { version: 1, items: [ideas.items[0]] } })).not.toHaveProperty('ideas');

        const full = buildStoryBundle({ ...parts, includeIdeas: true });
        expect(full.ideas.items.map(item => item.id)).toEqual(['a', 'b', 'c']);
        expect(parseStoryBundle(JSON.stringify(full)).ideas).toEqual(full.ideas);
        expect(parseStoryBundle({ ...full, includesPrivate: undefined }).ideas.items.map(item => item.id)).toEqual(['b']);
        for (const write of [toMarkdown, toHtml, toPlainText]) expect(write(full.manuscript)).not.toContain('SENTINEL');
    });

    it('keeps \'nothing analysed yet\' in the Librarian state instead of reading it as passage 0', () => {
        const state = { lastAnalyzedMesId: null, suggestions: [{ name: 'Lamp', content: 'Brass.', mesId: null, createdAt: 3 }], activity: [{ at: 4, mesId: null }] };
        const once = normalizeBundleLibrarian(state);
        expect(once.lastAnalyzedMesId).toBeNull();
        expect(once.suggestions[0].mesId).toBeNull();
        expect(once.activity[0].mesId).toBeNull();
        expect(normalizeBundleLibrarian(JSON.parse(JSON.stringify(once)))).toEqual(once);
        expect(normalizeBundleLibrarian({ lastAnalyzedMesId: 7 }).lastAnalyzedMesId).toBe(7);
        expect(state.lastAnalyzedMesId).toBeNull();
    });

    it('rejects anything that is not a Story Bundle, a newer version or an oversized file', () => {
        expect(() => parseStoryBundle('not json')).toThrow('This file is not a Story Bundle.');
        expect(() => parseStoryBundle(JSON.stringify({ format: 'errata', version: 1 }))).toThrow('This file is not a Story Bundle.');
        expect(() => parseStoryBundle(JSON.stringify([1, 2]))).toThrow('This file is not a Story Bundle.');
        expect(() => parseStoryBundle({ format: BUNDLE_FORMAT, version: 0 })).toThrow('This file is not a Story Bundle.');
        expect(() => parseStoryBundle(null)).toThrow('This file is not a Story Bundle.');
        expect(() => parseStoryBundle({ format: BUNDLE_FORMAT, version: 2 })).toThrow('newer version of Meownuscript');
        expect(() => parseStoryBundle(' '.repeat(MAX_BUNDLE_BYTES + 1))).toThrow('That file is too large for a Story Bundle.');
    });

    it('normalises a sparse or hostile bundle into safe, bounded data', () => {
        const parsed = parseStoryBundle({
            format: BUNDLE_FORMAT,
            version: 1,
            title: '  ',
            manuscript: { title: 'Found', chapters: [{ title: 'One', scenes: [{ passages: [{ text: ' Hi. ' }, { text: 7 }, null] }, 'junk'] }, null] },
            outline: 'nope',
            archive: [{ id: 'a', text: 'x', message: { mes: 'dup', swipes: ['dup'], is_user: true } }, { id: 2 }],
            lore: [{ content: 'Lore', key: 'a, b' }, 'junk'],
            errata: { blocks: [{ name: 'Old', content: 'Text', run: () => 1 }] },
        });
        expect(parsed.title).toBe('Found');
        expect(parsed.manuscript.chapters).toEqual([{ id: null, title: 'One', words: 1, scenes: [{ id: null, title: '', words: 1, passages: [{ index: 0, text: 'Hi.', joined: false }] }] }]);
        expect(parsed.outline).toEqual([]);
        expect(parsed.archive).toHaveLength(1);
        expect(parsed.archive[0].message).toEqual({ is_user: true });
        expect(parsed.lore[0].keys).toEqual(['a', 'b']);
        expect(parsed.legacyErrata).toEqual([{ name: 'Old', content: 'Text' }]);
        expect(parsed.librarian.contradictions).toEqual([]);
    });
});

describe('Story Bundle import', () => {
    const errataBundle = () => ({
        ...fullBundle(),
        legacyErrata: [
            { name: 'Voice', content: 'Write in a hushed voice.', enabled: true, role: 'system' },
            { name: 'Dice', type: 'js', content: 'return roll(6);' },
        ],
    });

    it('imports legacy Errata blocks as switched-off read-only notes and never touches the manuscript', async () => {
        const before = structuredClone(context.chat);
        const report = await importFromBundle(errataBundle(), { legacyErrata: true });
        expect(report.errors).toEqual([]);
        expect(report.legacyErrata).toEqual({ imported: 2, scripts: 1, skipped: 0 });
        const saved = context.chatMetadata.story_mode.promptConfig.customBlocks;
        expect(saved.map(block => [block.name, block.enabled, block.readOnly])).toEqual([
            ['Voice', false, true],
            ['Dice (script)', false, true],
        ]);
        expect(saved[0].note).toBe('Imported from Errata as a read-only note. It is never sent to the model.');
        expect(saved[1].note).toBe('Imported from Errata as text. Scripts never run in Meownuscript.');
        expect(context.chat).toEqual(before);
        expect(context.saveChat).not.toHaveBeenCalled();
        expect(context.chatMetadata.story_mode.outline).toEqual(storyOutline());
        expect(fetchCalls).toHaveLength(0);
    });

    it('merges Errata notes beside existing blocks without replacing them', () => {
        const current = { customBlocks: [{ id: 'mine', name: 'Mine', content: 'Mine stays.' }] };
        const merged = mergeLegacyErrata(current, [{ name: 'Old', content: 'Old text', enabled: true }]);
        expect(merged.config.customBlocks.map(block => [block.id === 'mine', block.enabled, block.readOnly === true])).toEqual([[true, true, false], [false, false, true]]);
        expect(mergeLegacyErrata(current, 'nope').imported).toBe(0);
    });

    it('adds Story Studio prompt blocks without overwriting the chat\'s own and skips duplicates', async () => {
        context.chatMetadata.story_mode.promptConfig = { templates: { sceneSetting: 'My scene template {{direction}}' }, customBlocks: [{ id: 'tone', name: 'Tone', content: 'Keep it quiet.' }, { id: 'own', name: 'Own', content: 'Mine.' }] };
        const bundle = { ...fullBundle(), promptBlocks: { templates: { sceneSetting: 'Their scene {{direction}}', refinePassage: 'Their refine {{story}}' }, customBlocks: [{ id: 'tone', name: 'Tone', content: 'Keep it quiet.' }, { id: 'own', name: 'Pacing', content: 'Slow down.', enabled: false }] } };
        const report = await importFromBundle(bundle, { promptBlocks: true });
        expect(report.promptBlocks).toEqual({ imported: 1, filled: 1, skipped: 0 });
        const saved = context.chatMetadata.story_mode.promptConfig;
        expect(saved.templates.sceneSetting).toBe('My scene template {{direction}}');
        expect(saved.templates.refinePassage).toBe('Their refine {{story}}');
        expect(saved.customBlocks.map(block => block.name)).toEqual(['Tone', 'Own', 'Pacing']);
        const pacing = saved.customBlocks[2];
        expect(pacing.id).not.toBe('own');
        expect(pacing.enabled).toBe(false);
        expect(mergePromptConfig({}, { customBlocks: Array.from({ length: 30 }, (_, index) => ({ name: `B${index}`, content: `Text ${index}` })) })).toMatchObject({ imported: 24, skipped: 0 });
    });

    it('adds archived passages to this chat\'s archive and skips ones already there', async () => {
        const existing = makeArchiveEntry(storyChat(), 6, { id: 'arc-old', at: '2026-12-01T00:00:00.000Z' });
        const bundle = { ...fullBundle(), archive: [...fullBundle().archive, { ...existing }] };
        sidecar.state(context.chatId).archive = [existing];
        const report = await importFromBundle(bundle, { archive: true });
        expect(report.archive).toEqual({ imported: 1, skipped: 1 });
        expect(fetchCalls.map(call => call.url)).toEqual(['/api/story-studio/state/get', '/api/story-studio/state/save']);
        expect(fetchCalls[1].body.patch.archive.map(entry => entry.id)).toEqual(['arc-old', 'arc-1']);
        expect(fetchCalls[1].body).toEqual({ ...sidecarIdentity(context), expectedRevisions: expect.objectContaining({ archive: 'a0' }), patch: { archive: expect.any(Array) } });
        expect(context.chatMetadata.story_mode.counts.archived).toBe(2);
        expect(context.saveChat).not.toHaveBeenCalled();
        expect(mergeArchive([existing], [{ ...existing, id: 'other' }])).toMatchObject({ imported: 0, skipped: 1 });
    });

    it('keeps a full archive intact on import', async () => {
        const archive = Array.from({ length: 200 }, (_, i) => ({ id: 'saved-' + i, text: 'Passage ' + i, originalIndex: i }));
        sidecar.state(context.chatId).archive = archive;
        const report = await importFromBundle(fullBundle(), { archive: true });
        expect(report.errors).toHaveLength(1);
        expect(report.archive.imported).toBe(0);
        expect(sidecar.state(context.chatId).archive).toEqual(archive);
        expect(fetchCalls).toHaveLength(1);
    });

    it('reports a missing Story Studio server instead of losing the archive', async () => {
        fetchReplies.push(reply(404, null));
        const report = await importFromBundle(fullBundle(), { archive: true });
        expect(report.archive.imported).toBe(0);
        expect(report.errors).toHaveLength(1);
        expect(fetchCalls).toHaveLength(1);
    });

    it('refuses a file that is not a bundle before changing anything', async () => {
        await expect(importFromBundle({ format: 'other' }, { promptBlocks: true, archive: true })).rejects.toThrow('This file is not a Story Bundle.');
        expect(context.saveMetadata).not.toHaveBeenCalled();
        expect(fetchCalls).toHaveLength(0);
    });
});

describe('Story Studio export check', () => {
    const model = () => exportModel(context, { outline: storyOutline() }, { title: 'The Keeper' });

    it('accepts every format that holds the whole story', () => {
        installContext({ chat: [...storyChat(), { mes: '<b>"5 * 3 < 20" & \'more\'</b>\r\n\r\n\u706f\u53f0 \u{1F431}' }] });
        const story = model();
        const html = toHtml(story, {});
        expect(() => assertExportHolds(story, toMarkdown(story), 'markdown')).not.toThrow();
        expect(() => assertExportHolds(story, toPlainText(story), 'text')).not.toThrow();
        expect(() => assertExportHolds(story, html, 'html')).not.toThrow();
        const json = JSON.stringify(buildStoryBundle({ model: story }));
        expect(() => assertExportHolds(story, parseStoryBundle(json), 'bundle')).not.toThrow();
    });

    it('refuses a file that lost or changed a passage', () => {
        const story = model();
        const cut = (text) => text.replace('Morning came grey.', '');
        expect(() => assertExportHolds(story, cut(toMarkdown(story)), 'markdown')).toThrow('whole story');
        expect(() => assertExportHolds(story, cut(toPlainText(story)), 'text')).toThrow('whole story');
        expect(() => assertExportHolds(story, cut(toHtml(story, {})), 'html')).toThrow('whole story');
        const bundle = buildStoryBundle({ model: story });
        bundle.manuscript.chapters[0].scenes[0].passages[0].text = 'Something else.';
        expect(() => assertExportHolds(story, bundle, 'bundle')).toThrow('whole story');
    });

    it('keeps a very long pasted passage whole in a Story Bundle', () => {
        installContext({ chat: [{ mes: 'word '.repeat(60000) }] });
        const story = exportModel(context, {}, { title: 'Long' });
        const bundle = parseStoryBundle(JSON.stringify(buildStoryBundle({ model: story })));
        expect(() => assertExportHolds(story, bundle, 'bundle')).not.toThrow();
    });
});

describe('Story Studio export dialog', () => {
    it('uses Story Studio chips with one accent-filled primary action and plain UI copy', () => {
        const code = source('src/export.js');
        expect(code).toContain('export async function openExportDialog()');
        expect(code).toContain('button(\'Export\'');
        expect(code).toContain('sbstory-export-primary');
        expect(code).toContain('popup.dlg.classList.add(\'sbstory-dialog\', \'sbstory-export\')');
        expect(code).toContain('import(\'../../../../../lib/jszip.min.js\')');
        expect(code).not.toMatch(/\u2014/u);
        expect(code).not.toMatch(/\$\{[^}]+\}\s*\$\{/u);
    });
});

test('an export is named after the saved story title, then the group or character', () => {
    const titled = title => ({ name2: 'Mara', chatMetadata: { story_mode: { title } } });
    expect(defaultStoryTitle(titled('  The Twelfth\n Lantern '))).toBe('The Twelfth Lantern');
    expect(defaultStoryTitle(titled(''))).toBe('Mara');
    expect(defaultStoryTitle({ groupId: '1', groups: [{ id: '1', name: 'Harbour crew' }], name2: 'Mara' })).toBe('Harbour crew');
    expect(defaultStoryTitle({})).toBe('Story');
    expect(defaultStoryTitle({ name2: 'Narrator', standaloneStory: { title: 'The Lamplighter' } })).toBe('The Lamplighter');
});
