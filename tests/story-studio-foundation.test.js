'use strict';

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { FONT_STACKS, PAPERS, DEFAULT_PAPER_SETTINGS, contrast, normalizePaperSettings, paperCss, pickPaper, resolvePaper } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/papers.js';
import { addEntry, anchorRevision, buildOutlineTree, normalizeOutline, removeEntry, renameEntry, syncOutline } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/binder.js';
import { acceptBeat, addBeat, beatDirection, beatPosition, dismissBeat, markWritten, moveBeat, normalizeBeats, pendingBeatAt, reopenBeat, setBeatStatus } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/beats.js';
import { BODY_CLASS, DEFAULT_SETTINGS, countWords, normalizeSettings } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const source = relative => readFileSync(fileURLToPath(new URL(relative, extensionRoot)), 'utf8');

describe('Story Studio paper stocks', () => {
    const stocks = Object.values(PAPERS);

    it('ships five light and five dark stocks with the expected ids and names', () => {
        expect(stocks.map(paper => paper.id)).toEqual(['parchment', 'vellum', 'cotton', 'linen', 'sage', 'midnight', 'espresso', 'sepia-dusk', 'charcoal', 'forest-ink']);
        expect(stocks.map(paper => paper.name)).toEqual(['Warm Parchment', 'Cream Vellum', 'Crisp Cotton', 'Laid Linen', 'Sage Bond', 'Fountain Midnight', 'Espresso Rag', 'Warm Sepia Dusk', 'Charcoal Vellum', 'Forest Ink']);
        expect(stocks.filter(paper => paper.tone === 'light')).toHaveLength(5);
        expect(stocks.filter(paper => paper.tone === 'dark')).toHaveLength(5);
        for (const paper of stocks) {
            expect(paper.tone === 'dark' ? contrast(paper.ink, paper.sheet) > 7 : true).toBe(true);
        }
    });

    it.each(stocks)('$name keeps ink, muted ink and borders readable on every surface', paper => {
        for (const surface of ['sheet', 'desk', 'chrome', 'raised', 'highlight', 'tint']) {
            expect(contrast(paper.ink, paper[surface])).toBeGreaterThanOrEqual(4.5);
        }
        for (const surface of ['sheet', 'chrome', 'raised']) {
            expect(contrast(paper.muted, paper[surface])).toBeGreaterThanOrEqual(4.5);
            expect(contrast(paper.border, paper[surface])).toBeGreaterThanOrEqual(3);
        }
        expect(contrast(paper.accent, paper.sheet)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(paper.onAccent, paper.accent)).toBeGreaterThanOrEqual(4.5);
    });

    it('writes one rule per stock and per typography choice', () => {
        const css = paperCss();
        for (const paper of stocks) {
            expect(css).toContain(`body.sbstory[data-sbstory-paper='${paper.id}']`);
        }
        expect(css).toContain('url(\'/img/neconyan/paper-fibre.webp\')');
        expect(css).toContain('body.sbstory[data-sbstory-width=\'trade\'] { --sbst-measure: 70ch; }');
        expect(css).toContain('body.sbstory[data-sbstory-leading=\'book\'] { --sbst-leading: 1.75; }');
        expect(css).not.toContain('transition');
    });

    it('fills defaults, drops unknown values and honours the old serif switch', () => {
        expect(normalizePaperSettings({})).toEqual({ ...DEFAULT_PAPER_SETTINGS });
        expect(normalizePaperSettings(null)).toEqual({ ...DEFAULT_PAPER_SETTINGS });
        expect(normalizePaperSettings({ serif: true }).font).toBe('book-serif');
        expect(normalizePaperSettings({}).font).toBe('nunito');
        expect(FONT_STACKS.nunito.stack).toMatch(/^"Nunito",/);
        // Every settings save used to write the old default out, so it is not a choice.
        expect(normalizePaperSettings({ font: 'clean-sans', serif: false }).font).toBe('nunito');
        for (const font of ['book-serif', 'editorial-serif', 'plain-sans', 'typewriter-mono', 'nunito']) {
            expect(normalizePaperSettings({ font }).font).toBe(font);
        }
        expect(normalizePaperSettings({ paper: 'nope', width: 'huge', grain: false })).toMatchObject({ paper: 'auto', width: 'trade', grain: false });
    });

    it('resolves auto, locked and per-chat papers', () => {
        const auto = resolvePaper({ settings: DEFAULT_PAPER_SETTINGS, tone: 'dark' });
        expect(auto).toMatchObject({ id: 'midnight', mode: 'auto' });
        expect(resolvePaper({ settings: DEFAULT_PAPER_SETTINGS, tone: 'light' }).id).toBe('parchment');
        expect(resolvePaper({ settings: { paper: 'sage' }, tone: 'dark' })).toMatchObject({ id: 'sage', mode: 'locked' });
        expect(resolvePaper({ settings: { paper: 'sage' }, override: 'espresso', tone: 'light' })).toMatchObject({ id: 'espresso', mode: 'chat' });
        expect(resolvePaper({ settings: { paper: 'sage', lightPaper: 'linen' }, override: 'unknown', tone: 'light' })).toMatchObject({ id: 'sage', mode: 'locked' });
        expect(resolvePaper({ settings: { lightPaper: 'midnight' }, tone: 'light' }).id).toBe('parchment');
    });

    it('picks a stock for the narrowest scope that decides what is shown', () => {
        // Auto keeps following the tone; the pick only replaces the half of the pair it belongs to.
        expect(pickPaper(DEFAULT_PAPER_SETTINGS, 'linen')).toEqual({ lightPaper: 'linen' });
        expect(pickPaper(DEFAULT_PAPER_SETTINGS, 'espresso')).toEqual({ darkPaper: 'espresso' });
        expect(resolvePaper({ settings: { ...DEFAULT_PAPER_SETTINGS, ...pickPaper(DEFAULT_PAPER_SETTINGS, 'linen') }, tone: 'light' })).toMatchObject({ id: 'linen', mode: 'auto' });
        expect(resolvePaper({ settings: { ...DEFAULT_PAPER_SETTINGS, ...pickPaper(DEFAULT_PAPER_SETTINGS, 'linen') }, tone: 'dark' }).id).toBe('midnight');
        // One stock locked for the account: the pick replaces it.
        expect(pickPaper({ paper: 'sage' }, 'midnight')).toEqual({ paper: 'midnight' });
        expect(pickPaper(null, 'sage')).toEqual({ lightPaper: 'sage' });
        expect(pickPaper(DEFAULT_PAPER_SETTINGS, 'nope')).toEqual({});
    });

    it('keeps the global settings backward compatible and lets the font drive the serif flag', () => {
        expect(normalizeSettings({ defaultOn: true, serif: true })).toMatchObject({ defaultOn: true, serif: true, font: 'book-serif', paper: 'auto', zen: false });
        expect(normalizeSettings({ font: 'typewriter-mono' })).toMatchObject({ serif: false, font: 'typewriter-mono' });
        expect(Object.keys(normalizeSettings({}))).toEqual(expect.arrayContaining(Object.keys(DEFAULT_SETTINGS)));
        expect(normalizeSettings({ unknown: 1 })).not.toHaveProperty('unknown');
    });
});

describe('Story Studio outline and binder', () => {
    const chat = [
        { mes: 'Opening line of the book.' },
        { mes: 'Second passage with more words here.' },
        { mes: 'A scene starts here.' },
        { mes: 'Last passage.' },
    ];
    const options = { locale: 'en', countWords };

    it('adds, renames and removes headings without touching prose', () => {
        let outline = addEntry([], { kind: 'chapter', title: 'The Beginning', anchor: 0 });
        expect(outline).toHaveLength(1);
        const chapterId = outline[0].id;
        outline = addEntry(outline, { kind: 'scene', title: 'A quiet morning', anchor: 2, parent: chapterId });
        outline = addEntry(outline, { kind: 'bogus', title: 'Nope', anchor: 1 });
        expect(outline.map(entry => entry.kind)).toEqual(['chapter', 'scene']);
        expect(outline[0].id.startsWith('crypto')).toBe(false);
        outline = renameEntry(outline, chapterId, 'Part One');
        expect(outline[0].title).toBe('Part One');
        outline = removeEntry(outline, chapterId);
        expect(outline).toHaveLength(1);
        expect(outline[0].parent).toBeNull();
        expect(chat.map(message => message.mes)).toEqual(['Opening line of the book.', 'Second passage with more words here.', 'A scene starts here.', 'Last passage.']);
    });

    it('re-anchors headings that moved and returns the same array when nothing changed', () => {
        let outline = addEntry([], { kind: 'chapter', title: 'One', anchor: 1 });
        const repaired = syncOutline(outline, chat);
        expect(repaired[0].anchor).toBe(1);
        expect(typeof repaired[0].rev).toBe('string');
        expect(syncOutline(repaired, chat)).toBe(repaired);
        expect(syncOutline(repaired, chat)).toBe(repaired);
        const shifted = syncOutline(repaired, [{ mes: 'New first.' }, ...chat]);
        expect(shifted[0].anchor).toBe(2);
        expect(syncOutline(repaired, [])).toEqual([]);
    });

    it('keeps a heading on an edited or swiped passage and above a system note', () => {
        const first = syncOutline(addEntry([], { kind: 'chapter', title: 'One', anchor: 1 }), chat);
        const rewritten = [{ ...chat[0] }, { mes: 'Rewritten opening that shares nothing with the old text.' }, ...chat.slice(2)];
        // Editing is a core Story Mode feature: the chapter title above the passage survives it.
        const edited = syncOutline(first, rewritten);
        expect(edited).toHaveLength(1);
        expect(edited[0]).toMatchObject({ id: first[0].id, anchor: 1, title: 'One' });
        expect(edited[0].rev).not.toBe(first[0].rev);
        expect(syncOutline(edited, rewritten)).toBe(edited);

        const noted = [{ mes: 'Story Mode is on for this chat.', is_system: true }, ...chat];
        const aboveNote = syncOutline(addEntry([], { kind: 'chapter', title: 'Front', anchor: 0 }), noted);
        expect(aboveNote[0]).toMatchObject({ anchor: 0, rev: anchorRevision('Story Mode is on for this chat.') });
        expect(syncOutline(aboveNote, noted)).toBe(aboveNote);
    });

    it('moves a heading to the nearest copy of its passage and drops it only when its index is gone', () => {
        const book = [{ mes: 'Alpha opening.' }, { mes: 'Beta opening.' }, { mes: 'Gamma opening.' }];
        const pinned = syncOutline(addEntry([], { kind: 'chapter', title: 'One', anchor: 1 }), book);
        // Two copies of the passage survive a rewrite of the chat; the nearer one wins.
        const copied = syncOutline(pinned, [{ mes: 'Alpha opening.' }, { mes: 'Replaced.' }, { mes: 'Beta opening.' }, { mes: 'Gamma opening.' }, { mes: 'Beta opening.' }]);
        expect(copied[0]).toMatchObject({ id: pinned[0].id, anchor: 2 });
        // The heading's own index is gone, and so is its passage.
        expect(syncOutline(pinned, [{ mes: 'Only one message is left.' }])).toEqual([]);
        // The index survives but holds a different passage: the heading stays where it was.
        const replaced = syncOutline(pinned, [{ mes: 'Alpha opening.' }, { mes: 'Something else.' }, { mes: 'Gamma opening.' }]);
        expect(replaced[0]).toMatchObject({ id: pinned[0].id, anchor: 1 });
    });

    it('keeps the saved structure small, ordered and identical across repeated passes', () => {
        let outline = addEntry([], { kind: 'chapter', title: 'One', anchor: 0 });
        outline = addEntry(outline, { kind: 'scene', title: 'A quiet morning', anchor: 0, parent: outline[0].id });
        outline = syncOutline(outline, chat);
        // A chapter heading always comes before the scenes at the same anchor.
        expect(outline.map(entry => entry.kind)).toEqual(['chapter', 'scene']);
        expect(normalizeOutline([...outline].reverse()).map(entry => entry.kind)).toEqual(['chapter', 'scene']);
        const saved = JSON.stringify(outline);
        expect(saved.length).toBeLessThan(300);
        for (const message of chat) {
            expect(saved).not.toContain(message.mes);
        }
        for (let pass = 0; pass < 6; pass++) {
            outline = normalizeOutline(syncOutline(normalizeOutline(outline), chat));
        }
        expect(JSON.stringify(outline)).toBe(saved);
        for (const entry of outline) {
            expect(Object.keys(entry).sort()).toEqual(['anchor', 'id', 'kind', 'parent', 'rev', 'title']);
        }
        const tree = buildOutlineTree(outline, chat, options);
        expect(tree.chapters[0].scenes.map(scene => scene.entry.id)).toEqual([outline[1].id]);
        const beats = normalizeBeats(addBeat([], { text: 'A storm rolls in', anchor: 2 }));
        const beatsSaved = JSON.stringify(beats);
        for (let pass = 0; pass < 6; pass++) {
            expect(JSON.stringify(normalizeBeats(beats))).toBe(beatsSaved);
        }
    });

    it('counts words per chapter and scene', () => {
        const chapter = addEntry([], { kind: 'chapter', title: 'One', anchor: 0 });
        const withScene = addEntry(chapter, { kind: 'scene', title: 'Scene', anchor: 2, parent: chapter[0].id });
        const tree = buildOutlineTree(withScene, chat, options);
        expect(tree.chapters).toHaveLength(1);
        const words = messages => messages.reduce((total, message) => total + countWords(message.mes, 'en'), 0);
        expect(tree.chapters[0].words).toBe(words(chat));
        expect(tree.chapters[0].scenes[0].words).toBe(words(chat.slice(2)));
        expect(tree.loose).toHaveLength(0);
        const loose = buildOutlineTree(addEntry([], { kind: 'scene', title: 'Loose', anchor: 3 }), chat, options);
        expect(loose.loose[0].words).toBe(2);
        expect(normalizeOutline('bad')).toEqual([]);
    });
});

describe('Story Studio scene beats', () => {
    it('normalises saved beats and feeds a pending beat to the continuation as a direction', () => {
        const beats = normalizeBeats([{ id: 'b1', anchor: 3, text: '  She opens the  door.  ', length: 'long' }, { anchor: 1, text: '' }, null]);
        expect(beats).toEqual([{ id: 'b1', anchor: 3, text: 'She opens the  door.', length: 'long', status: 'pending', written: null }]);
        const direction = beatDirection(beats[0]);
        expect(direction).toContain('She opens the door.');
        expect(direction).toContain('300 words');
        expect(beatDirection({ ...beats[0], length: 'preset' })).not.toContain('words in this passage');
    });

    it('adds, queues, writes, re-opens and archives beats', () => {
        let beats = addBeat([], { text: 'A storm rolls in', anchor: 2 });
        const id = beats[0].id;
        expect(beats[0].length).toBe('medium');
        expect(pendingBeatAt(beats, 2).id).toBe(id);
        expect(pendingBeatAt(beats, 1)).toBeNull();
        beats = markWritten(beats, { id, index: 3 });
        expect(beats[0]).toMatchObject({ status: 'written', written: 3 });
        expect(pendingBeatAt(beats, 2)).toBeNull();
        beats = reopenBeat(beats, id);
        expect(beats[0]).toMatchObject({ status: 'pending', written: null });
        beats = setBeatStatus(beats, id, 'archived');
        expect(beats[0].status).toBe('archived');
        expect(addBeat(beats, { text: 'x', anchor: -1 })).toEqual(beats);
    });

    it('accepts a beat as written and locked, and re-opening clears the lock', () => {
        let beats = addBeat([], { text: 'The bell tolls', anchor: 4 });
        const id = beats[0].id;
        beats = acceptBeat(beats, id);
        expect(beats[0]).toMatchObject({ status: 'written', written: 4, accepted: true });
        expect(normalizeBeats(beats)[0].accepted).toBe(true);
        expect(pendingBeatAt(beats, 4)).toBeNull();
        beats = reopenBeat(beats, id);
        expect(beats[0]).not.toHaveProperty('accepted');
        expect(beats[0].status).toBe('pending');
        // A stray flag on a pending beat is not kept.
        expect(normalizeBeats([{ id: 'x', anchor: 1, text: 'y', status: 'pending', accepted: true }])[0]).not.toHaveProperty('accepted');
    });

    it('dismisses a beat without writing it and reorders beats among the same passage only', () => {
        let beats = addBeat([], { text: 'First', anchor: 2 });
        beats = addBeat(beats, { text: 'Elsewhere', anchor: 5 });
        beats = addBeat(beats, { text: 'Second', anchor: 2 });
        const [first, elsewhere, second] = beats.map(beat => beat.id);
        expect(beatPosition(beats, second)).toEqual({ index: 1, count: 2 });
        const moved = moveBeat(beats, second, -1);
        expect(moved.map(beat => beat.id)).toEqual([second, elsewhere, first]);
        expect(beatPosition(moved, second)).toEqual({ index: 0, count: 2 });
        expect(moveBeat(moved, second, -1)).toEqual(moved);
        expect(moveBeat(moved, elsewhere, 1)).toEqual(moved);
        expect(moveBeat(moved, first, 2)).toEqual(moved);
        const dismissed = dismissBeat(moved, first);
        expect(dismissed.map(beat => beat.id)).toEqual([second, elsewhere]);
    });

    it('keeps a version before big hand edits by default', () => {
        expect(DEFAULT_SETTINGS.autoSnapshotEdits).toBe(true);
        expect(normalizeSettings({}).autoSnapshotEdits).toBe(true);
        expect(normalizeSettings({ autoSnapshotEdits: false }).autoSnapshotEdits).toBe(false);
    });
});

describe('Story Studio shell contract', () => {
    it('exposes the inspector mount points for later phases', () => {
        const studio = source('src/studio.js');
        for (const id of ['sbstory-studio-header', 'sbstory-binder', 'sbstory-inspector', 'sbstory-preset-slot', 'sbstory-inspector-codex', 'sbstory-inspector-workshop', 'sbstory-inspector-librarian', 'sbstory-inspector-prompts']) {
            expect(studio).toContain(`'${id}'`);
        }
        expect(studio).toContain('{ id: \'codex\', label: \'Codex\' }');
        expect(studio).toContain('{ id: \'workshop\', label: \'Workshop\' }');
        expect(studio).toContain('{ id: \'librarian\', label: \'Librarian\' }');
        expect(studio).toContain('{ id: \'prompts\', label: \'Prompts & Debug\' }');
        expect(studio).not.toContain('sbstory-inspector-memory');
        expect(studio).toContain('export function registerInspectorPanel');
        expect(studio).toContain('(min-width: 1100px)');
        expect(studio).toContain(BODY_CLASS);
    });

    it('fills empty inspector panels and closes panes on every layout', () => {
        const studio = source('src/studio.js');
        for (const tab of ['codex', 'workshop', 'librarian', 'prompts']) {
            expect(studio).toContain(`${tab}: '`);
        }
        // The placeholder shows until a phase registers a renderer, and again after it stops.
        expect(studio.match(/fillPanel\(/gu)?.length).toBeGreaterThanOrEqual(4);
        expect(studio).toContain('h(\'p\', \'sbstory-empty\', text)');
        // A closed pane is hidden in the three-pane layout too, so none of it covers the manuscript.
        expect(studio).toContain('showPane(nodes.binder, binderOpen');
        expect(studio).toContain('showPane(nodes.inspector, inspectorOpen');
        expect(studio).toContain('pane.hidden = !shown');
        // Slide-overs start below the studio header, so the header's buttons and the pane's own close button both take a click.
        expect(studio).toContain('headerSize ??= new ResizeObserver(measureHeader)');
        expect(studio).toContain('nodes.sheld.style.setProperty(\'--sbst-header-height\'');
        expect(studio).toContain('nodes.sheld.style.removeProperty(\'--sbst-header-height\')');
        expect(source('style.css')).toContain('top: calc(var(--sbst-pane-top) + var(--sbst-header-height, 44px));');
        // The header toggles show their state: an open pane or popover, and Zen, stay marked.
        expect(studio).toContain('nodes.menu?.querySelector(\'[data-sbstory-menu-zen]\')?.setAttribute(\'aria-checked\', String(zen))');
        expect(source('style.css')).toContain('.sbstory-chip[aria-expanded="true"]');
        expect(source('style.css')).toContain('.menu_button.sbstory-chip[aria-expanded="true"]:not(.disabled):not([disabled])');
    });

    it('picks a paper stock through the narrowest scope and keeps its focus', () => {
        const studio = source('src/studio.js');
        expect(studio).toContain('pickPaper(api.getSettings(), stockId)');
        expect(studio).toContain('await setChatPaper(stockId)');
        // A note explains a stock saved for the other tone.
        expect(studio).toContain('\'sbstory-pop-notice\'');
        expect(source('style.css')).toContain('.sbstory-pop-notice');
    });

    it('keeps the writing actions accent filled and the inspector tabs labelled as tabs', () => {
        const css = source('style.css');
        const studio = source('src/studio.js');
        const manuscript = source('src/manuscript.js');
        // The accent fill outranks the plain tool fill by coming later at the same strength.
        const plain = css.indexOf('#sheld .menu_button:is(.sbstory-mini, .sbstory-quiet, .sbstory-beat-add, .sbstory-entry-jump, .sbstory-beat-row):not(.disabled):not([disabled]) {');
        const accent = css.indexOf('#sheld .menu_button:is(.sbstory-primary, .sbstory-beat-write, .sbstory-draft-generate):not(.disabled):not([disabled]) {');
        expect(plain).toBeGreaterThan(-1);
        expect(accent).toBeGreaterThan(plain);
        expect(css.slice(accent, css.indexOf('}', accent))).toContain('background: var(--neco-ginger);');
        expect(manuscript).toContain('write.classList.add(\'menu_button_primary\', \'sbstory-beat-write\')');
        // Tabs skip the host's button class, which the accessibility pass re-labels as a plain button.
        expect(studio).toContain('h(\'button\', \'sbstory-chip sbstory-tab\'');
        expect(studio.match(/role: 'tab'/gu)?.length).toBe(1);
        expect(css).toContain('.sbstory-tab[aria-selected="true"]');
        // The selected state is written as the strings ARIA needs, and the tab list keeps its arrow keys
        // from the host's swipe handler, while the manuscript's own arrow guard lets the tabs through.
        expect(studio).toContain('\'aria-selected\': tab.id === view.tab ? \'true\' : \'false\'');
        expect(studio).toContain('event.preventDefault();\n    event.stopPropagation();\n    const tab = INSPECTOR_TABS[next];');
        const ui = source('src/ui.js');
        const swipeKey = ui.indexOf('const swipeKey = (event.key === \'ArrowLeft\' || event.key === \'ArrowRight\') && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;');
        const tab = ui.indexOf('const onStudioTab = event.target instanceof Element && Boolean(event.target.closest(\'.sbstory-tab[role="tab"]\'))');
        const guard = ui.indexOf('if (swipeKey && !onStudioTab && composerIdle()) {\n            event.stopImmediatePropagation();');
        expect(swipeKey).toBeGreaterThan(-1);
        expect(tab).toBeGreaterThan(swipeKey);
        expect(guard).toBeGreaterThan(tab);
        // The close chip of each pane closes it.
        expect(studio).toContain('export function closePane(side)');
        expect(studio).toContain('node.addEventListener(\'click\', () => closePane(side))');
        // '+ Beat' stays the last node of its passage.
        expect(manuscript).toContain('if (mes.lastElementChild !== node) mes.append(node);');
        // Its label already starts with '+', like '+ Chapter' and '+ Scene', so it draws no second plus icon.
        expect(manuscript).toContain('node.append(h(\'span\', \'sbstory-btn-label\', label(\'+ Beat\', \'beat_add\')));');
    });

    it('keeps accent-filled labels readable on hover with any accent', () => {
        // The hover accent follows the secondary colour, so a hovered fill keeps the main accent and its contrast-matched ink.
        for (const file of ['style.css', 'workshop.css']) {
            const css = source(file);
            expect(css).not.toContain('--neco-ginger-hover');
            expect(css).not.toMatch(/var\(--neco-on-accent,\s*#/u);
        }
        const css = source('style.css');
        const hover = css.indexOf('#sheld .menu_button:is(.sbstory-primary, .sbstory-beat-write, .sbstory-draft-generate):hover:not(.disabled):not([disabled]) {');
        expect(hover).toBeGreaterThan(-1);
        expect(css.slice(hover, css.indexOf('}', hover))).toContain('background: var(--neco-ginger);');
        // A pending beat's muted ink is too faint on a dark accent's tint, so it reads in full ink when hovered.
        const pending = css.indexOf('#sheld .menu_button.sbstory-beat-row-pending:hover:not(.disabled):not([disabled]) {');
        expect(pending).toBeGreaterThan(-1);
        expect(css.slice(pending, css.indexOf('}', pending))).toContain('color: var(--sbst-ink);');
    });

    it('draws focus rings and field hints that stay visible with pale and dark accents', () => {
        const css = source('style.css');
        // Mint on parchment and Plum on midnight vanish as raw accent rings, so rings lean towards the page ink.
        expect(css).toContain('--sbst-focus-ring: color-mix(in srgb, var(--neco-ginger) 40%, var(--sbst-ink, var(--neco-ink)));');
        expect(css).toContain('--sb-focus-ring: var(--sbst-focus-ring);');
        for (const file of ['style.css', 'workshop.css']) {
            expect(source(file)).not.toMatch(/outline: 2px solid var\(--neco-ginger\)/u);
        }
        // The core ring rule outranks component rules, so the studio recolours it rather than restating it.
        expect(css).toMatch(/html body\.sbstory\.sbstory-studio :is\(button, a, input, textarea, select, summary, \[tabindex\]\):focus-visible \{\s*outline-color: var\(--sbst-focus-ring\);/u);
        // The core pins hint colour with !important, so the fields swap the token it reads.
        expect(css).toMatch(/#sbstory-export-dialog\) :is\(input, textarea\) \{\s*--SmartThemeEmColor: var\(--sbst-muted\);/u);
        expect(css).toMatch(/#sbstory-export-dialog\) :is\(input, textarea\)::placeholder \{\s*color: var\(--sbst-muted\);/u);
    });

    it('paints the writing dock, the manuscript and the message tools from the paper', () => {
        const css = source('style.css');
        const studioSource = source('src/studio.js');
        // The dock takes the paper's chrome and ink, so it is light on light paper and dark on dark paper.
        const dock = css.indexOf('html body.sbstory.sbstory-studio #form_sheld {');
        expect(dock).toBeGreaterThan(-1);
        const dockRule = css.slice(dock, css.indexOf('}', dock));
        expect(dockRule).toContain('--neco-surface: var(--sbst-chrome);');
        expect(dockRule).toContain('--SmartThemeBodyColor: var(--sbst-ink);');
        expect(dockRule).toContain('--sb-button-bg: var(--sbst-raised);');
        // The chat bar wraps inside the manuscript column instead of scrolling its tools out of sight.
        expect(css).toContain('html body.sbstory.sbstory-studio #form_sheld #sb-bottom-chat-bar {\n    flex-wrap: wrap;');
        // Cat ears and sleeping cats stay off the manuscript and the dock.
        expect(css).toContain('html body.sbstory.sbstory-studio :is(#form_sheld, #send_form).neconyan-cat-panel::before');
        expect(css).toContain('html body.sbstory.sbstory-studio #chat .mes > .neconyan-message-sleeper');
        // The chosen typeface reaches every prose element a chat style may restyle.
        expect(css).toContain('#chat .mes .mes_text :is(p, li, blockquote, q, em, i, strong, b, span, font, h1, h2, h3, h4, h5, h6)');
        // Message tools rest until a pointer or keyboard reaches the passage, and stay while More is open.
        expect(css).toMatch(/@media \(hover: hover\) and \(pointer: fine\)[\s\S]*:is\(:hover, :focus-within, :has\(\.extraMesButtons\.visible\)\) \.mes_buttons \{\s*opacity: 1;/);
        // They wait in the strip under the passage, never over the first line of prose.
        expect(css).toMatch(/:not\(\.is_editing\) \.ch_name \{\s*position: absolute;\s*inset-block-end: 8px;/);
        expect(css).toMatch(/:not\(\.is_editing\) \.extraMesButtons \{\s*position: absolute;\s*inset-block-start: calc\(100% \+ 4px\);/);
        // Three panes leave the manuscript about 580px at 1280px with the sidebar open.
        expect(css).toContain('--sbst-binder-width: clamp(180px, 15vw, 280px);');
        expect(css).toContain('--sbst-inspector-width: clamp(232px, 20.5vw, 320px);');
        // From 1280 the panes widen a little, so Binder views and Inspector tabs each sit on
        // one line while the manuscript keeps about 500px.
        expect(css).toMatch(/@media \(min-width: 1280px\) \{\s*html body\.sbstory\.sbstory-studio \{\s*--sbst-binder-width: clamp\(224px, 17\.5vw, 300px\);\s*--sbst-inspector-width: clamp\(312px, 24\.375vw, 400px\);/);
        expect(css).toMatch(/\.sbstory-binder-views \{[^}]*grid-template-columns: repeat\(3, auto\);/);
        // Wider binders and the phone sheet keep three equal segments.
        expect(css).toMatch(/@container \(min-width: 290px\) \{\s*html body\.sbstory\.sbstory-studio #sbstory-binder \.sbstory-binder-views \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
        // Every screen folds Prompt Blocks, Story Wizard, Export, Zen and Settings into the More
        // menu, and the closed pre-write tray takes no height above the Story bar.
        expect(studioSource).not.toContain('sbstory-header-tools');
        expect(studioSource).not.toMatch(/button\('sbstory-(?:prompts|wizard|export)-button'|button\('sbstory-zen-toggle'/);
        expect(studioSource).toContain('studioMenuItem(\'Settings\', { icon: \'fa-gear\'');
        expect(css).toMatch(/\.sbstory-header #sbstory-more-button \.sbstory-chip-label \{\s*display: none;/);
        expect(css).toMatch(/#sbstory-prewrite-tray:not\(\[data-sbstory-prewrite-open\]\) \{\s*display: none;/);
        expect(studioSource).toContain('const MORE_MENU_LABEL = \'More studio tools\';');
        expect(studioSource).toContain('button(\'sbstory-more-button\', \'fa-ellipsis\', MORE_MENU_LABEL,');
        expect(studioSource).toContain('role: checked === null ? \'menuitem\' : \'menuitemcheckbox\'');
        // With a mouse every passage keeps a clear strip under its text, so the bar never covers a line.
        expect(css).toMatch(/@media \(hover: hover\) \{[\s\S]*?\.mes:not\(\[is_system="true"\]\) \.mes_block \{\s*padding: 0 0 var\(--sbst-passage-strip, 42px\) 0 !important;/);
        // Header focus rings sit inside the button, so the header never clips them.
        expect(css).toMatch(/#sbstory-studio-header :is\(\.menu_button, button, select, a\):focus-visible \{[^}]*outline-offset: -2px;/);
        // A replacement right after a deletion keeps a gap, so the two words never read as one.
        expect(css).toContain('.sbstory-diff-body .sbstory-diff-joined {');
        // The selection preview and the passage Refine preview share one word-diff renderer.
        expect(source('src/diff.js')).toContain('\'sbstory-diff-joined\'');
        expect(source('src/selection.js')).toContain('renderDiffSegments(');
        expect(source('src/variations.js')).toContain('renderDiffSegments(');
    });

    it('generates a beat on the beats route and offers Accept, Dismiss and reorder controls', () => {
        const manuscript = source('src/manuscript.js');
        expect(manuscript).toContain('api.continueStory({ hasText: false, direction: beatDirection(beat), beatId: beat.id })');
        for (const caption of ['Generate Beat', 'Accept beat', 'Dismiss beat', 'Move beat up', 'Move beat down', '+ Beat']) {
            expect(manuscript).toContain(`'${caption}'`);
        }
        const binder = source('src/binder.js');
        expect(binder).toContain('budgetSlot: \'sbstory-binder-budget-slot\'');
    });

    it('avoids crypto.randomUUID and CSS line comments in the extension', () => {
        for (const file of ['index.js', 'src/main.js', 'src/shell.js', 'src/api.js', 'src/archive.js', 'src/beats.js', 'src/binder.js', 'src/core.js', 'src/diff.js', 'src/manuscript.js', 'src/papers.js', 'src/passage-editor.js', 'src/selection.js', 'src/studio.js', 'src/timelines.js', 'src/ui.js', 'src/variations.js']) {
            expect(source(file)).not.toContain('crypto.randomUUID');
        }
        expect(source('style.css')).not.toMatch(/^\s*\/\//m);
    });
});
