import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import {
    buildExclusionPickerRows,
    buildExclusionSelection,
    buildPickerSuggestions,
    decisionPresetNeedsKey,
    describeNaturalModel,
    filterExclusionPickerRows,
    getEntryPreview,
    getNaturalControlVisibility,
    getNaturalFormValues,
    moveEntryInCardExclusions,
    orderPickerBooks,
    readNaturalFormField,
    sortExclusionPickerRows,
} from '../public/scripts/world-info-natural-ui-core.js';
import { collectCardSuggestionNames, getCardEntryExclusions, setCardEntryExclusions } from '../public/scripts/world-info-card-exclusions.js';
import { DEFAULT_NATURAL_SETTINGS } from '../public/scripts/world-info-natural.js';

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const key = (book, uid) => JSON.stringify([book, String(uid)]);

function genshin() {
    return {
        name: 'Genshin Impact',
        entries: {
            0: { uid: 0, key: ['Kaveh'], comment: 'Kaveh', content: 'Kaveh is a renowned architect from Sumeru.', displayIndex: 0 },
            1: { uid: 1, key: ['Alhaitham'], comment: 'Alhaitham', content: 'Alhaitham is the Scribe.', displayIndex: 1 },
            2: { uid: 2, key: ['Sumeru'], comment: 'Sumeru', content: 'Sumeru   is the nation\n\nof wisdom.', displayIndex: 2 },
            3: { uid: 3, key: ['Kaveh', 'Alhaitham'], comment: 'Kaveh and Alhaitham', content: 'Housemates.', displayIndex: 3 },
        },
    };
}

test('only decision presets that call an online service ask for a key', () => {
    expect(decisionPresetNeedsKey({ endpoint: 'https://api.typesafe.ai/v1/systemone' })).toBe(true);
    expect(decisionPresetNeedsKey({ endpoint: 'http://127.0.0.1:8000/v1/systemone' })).toBe(false);
    expect(decisionPresetNeedsKey(null)).toBe(false);
});

describe('excluded entries picker rows', () => {
    test('linked lorebooks come first and missing links are dropped', () => {
        expect(orderPickerBooks(['A', 'Genshin Impact', 'B', 'Extra'], ['Genshin Impact', 'Gone', 'Extra', 'Genshin Impact']))
            .toEqual({ linked: ['Genshin Impact', 'Extra'], other: ['A', 'B'] });
        expect(orderPickerBooks(['A'], [])).toEqual({ linked: [], other: ['A'] });
    });

    test('previews are one line and capped', () => {
        expect(getEntryPreview('a\n\n  b   c')).toBe('a b c');
        const long = getEntryPreview('word '.repeat(100), 20);
        expect(long.length).toBeLessThanOrEqual(20);
        expect(long.endsWith('\u2026')).toBe(true);
        expect(getEntryPreview(undefined)).toBe('');
    });

    test('rows carry titles, previews and the state of remembered exclusions', () => {
        const book = genshin();
        book.entries[1].comment = 'Scribe of the Akademiya';
        const rows = buildExclusionPickerRows({
            books: [book],
            stored: [
                { book: 'Genshin Impact', uid: '0', title: 'Kaveh' },
                { book: 'Genshin Impact', uid: '1', title: 'Alhaitham' },
                { book: 'Genshin Impact', uid: '9', title: 'Tighnari' },
                { book: 'Deleted Book', uid: '4', title: 'Nahida' },
            ],
        });
        const byKey = new Map(rows.map(row => [row.key, row]));
        expect(rows).toHaveLength(6);
        expect(byKey.get(key('Genshin Impact', 0))).toMatchObject({ title: 'Kaveh', status: 'ok', stored: true });
        expect(byKey.get(key('Genshin Impact', 1))).toMatchObject({ title: 'Scribe of the Akademiya', storedTitle: 'Alhaitham', status: 'changed' });
        expect(byKey.get(key('Genshin Impact', 2))).toMatchObject({ preview: 'Sumeru is the nation of wisdom.', status: 'ok', stored: false, keys: 'Sumeru' });
        expect(byKey.get(key('Genshin Impact', 9))).toMatchObject({ title: 'Tighnari', status: 'missing' });
        expect(byKey.get(key('Deleted Book', 4))).toMatchObject({ book: 'Deleted Book', status: 'missing' });
    });

    test('filters by lorebook, search words and the excluded-only switch, never hiding flagged rows by book', () => {
        const rows = buildExclusionPickerRows({
            books: [genshin(), { name: 'Other', entries: [{ uid: 5, key: ['Paimon'], comment: 'Paimon', content: 'Emergency food.' }] }],
            stored: [{ book: 'Gone', uid: '1', title: 'Nahida' }],
        });
        const titles = list => list.map(row => row.title);
        expect(titles(filterExclusionPickerRows(rows, { books: ['Other'] }))).toEqual(['Paimon', 'Nahida']);
        expect(titles(filterExclusionPickerRows(rows, { query: 'ARCHITECT' }))).toEqual(['Kaveh']);
        expect(titles(filterExclusionPickerRows(rows, { query: 'kaveh alhaitham' }))).toEqual(['Kaveh and Alhaitham']);
        expect(titles(filterExclusionPickerRows(rows, { query: 'food', books: ['Genshin Impact'] }))).toEqual([]);
        const selected = new Set([key('Genshin Impact', 2)]);
        expect(titles(filterExclusionPickerRows(rows, { excludedOnly: true, selected }))).toEqual(['Sumeru']);
    });

    test('sorts flagged rows first, then by lorebook order and entry order', () => {
        const rows = buildExclusionPickerRows({
            books: [{ name: 'Other', entries: [{ uid: 5, comment: 'Paimon', displayIndex: 0 }] }, genshin()],
            stored: [{ book: 'Gone', uid: '1', title: 'Nahida' }],
        });
        const sorted = sortExclusionPickerRows(rows, { bookOrder: ['Genshin Impact', 'Other'] }).map(row => row.title);
        expect(sorted).toEqual(['Nahida', 'Kaveh', 'Alhaitham', 'Sumeru', 'Kaveh and Alhaitham', 'Paimon']);
    });

    test('the saved selection keeps fresh titles and remembered titles for missing entries', () => {
        const rows = buildExclusionPickerRows({ books: [genshin()], stored: [{ book: 'Gone', uid: '1', title: 'Nahida' }] });
        const selection = buildExclusionSelection(rows, [key('Genshin Impact', 1), key('Gone', 1), key('Nowhere', 3)]);
        expect(selection).toEqual([
            { book: 'Genshin Impact', uid: '1', title: 'Alhaitham' },
            { book: 'Gone', uid: '1', title: 'Nahida' },
        ]);
        const store = setCardEntryExclusions(undefined, 'Kaveh & Alhaitham.png', selection);
        expect(getCardEntryExclusions(store, 'Kaveh & Alhaitham.png')).toEqual(selection);
    });

    test('suggests the people a duo card plays, not their relationship entry', () => {
        const names = collectCardSuggestionNames({ displayName: 'Kaveh & Alhaitham', castGroups: [], splitNames: ['Kaveh', 'Alhaitham'] });
        const suggestions = buildPickerSuggestions({ names, books: [genshin()] });
        expect(suggestions.map(item => item.title)).toEqual(['Kaveh', 'Alhaitham']);
        expect(suggestions[0]).toMatchObject({ key: key('Genshin Impact', 0), name: 'Kaveh', reason: 'title' });
        const skipped = buildPickerSuggestions({ names, books: [genshin()], excludedKeys: [key('Genshin Impact', 0)] });
        expect(skipped.map(item => item.title)).toEqual(['Alhaitham']);
    });

    test('cast aliases count as the member they belong to', () => {
        const names = collectCardSuggestionNames({ displayName: 'The Housemates', castGroups: [['Kaveh', 'Kaveh the Architect']] });
        const book = { name: 'B', entries: [{ uid: 7, key: ['Kaveh the Architect'], comment: '', content: '' }] };
        expect(buildPickerSuggestions({ names, books: [book] })).toMatchObject([{ uid: '7', name: 'Kaveh', reason: 'title' }]);
    });

    test('a moved entry keeps its exclusions under its new book and UID', () => {
        const store = {
            version: 1,
            cards: [
                { avatar: 'a.png', entries: [{ book: 'Old', uid: '3', title: 'Kaveh' }, { book: 'Old', uid: '4', title: 'Tighnari' }] },
                { avatar: 'b.png', entries: [{ book: 'New', uid: '8', title: 'Kaveh' }, { book: 'Old', uid: '3', title: 'Kaveh' }] },
            ],
        };
        const moved = moveEntryInCardExclusions(store, 'Old', 3, 'New', 8);
        expect(getCardEntryExclusions(moved, 'a.png')).toEqual([{ book: 'New', uid: '8', title: 'Kaveh' }, { book: 'Old', uid: '4', title: 'Tighnari' }]);
        expect(getCardEntryExclusions(moved, 'b.png')).toEqual([{ book: 'New', uid: '8', title: 'Kaveh' }]);
        expect(moveEntryInCardExclusions(store, 'Old', 3, 'Old', 3)).toEqual(moveEntryInCardExclusions(store, 'X', 1, 'Y', 2));
    });
});

describe('natural activation form', () => {
    test('shows only the controls for the chosen mode and model source', () => {
        expect(getNaturalControlVisibility(DEFAULT_NATURAL_SETTINGS)).toEqual({ on: false, random: false, ai: false, profile: false, decision: false, main: false });
        expect(getNaturalControlVisibility({ mode: 'random' })).toMatchObject({ on: true, random: true, ai: false, profile: false });
        expect(getNaturalControlVisibility({ mode: 'ai', modelSource: 'decision' })).toMatchObject({ on: true, random: false, ai: true, profile: false, decision: true });
        expect(getNaturalControlVisibility({ mode: 'ai' })).toMatchObject({ profile: true, decision: false, main: false });
        expect(getNaturalControlVisibility({ mode: 'random', modelSource: 'decision' }).decision).toBe(false);
    });

    test('form values reflect stored settings, defaults filling the gaps', () => {
        expect(getNaturalFormValues(undefined)).toEqual({
            mode: 'off', keywordMode: 'keep', modelSource: 'profile', chance: '15', maxEntries: '1', repeatAfter: '10',
            reuseOnSwipe: true, gentleIntroduction: true, profileId: '', decisionPreset: '',
        });
        expect(getNaturalFormValues({ mode: 'ai', chance: 140, profileId: 'p1', reuseOnSwipe: false })).toMatchObject({ mode: 'ai', chance: '100', profileId: 'p1', reuseOnSwipe: false });
    });

    test('control values become clamped settings patches', () => {
        expect(readNaturalFormField('mode', 'random')).toEqual({ mode: 'random' });
        expect(readNaturalFormField('mode', 'sometimes')).toBeNull();
        expect(readNaturalFormField('keywordMode', 'replace')).toEqual({ keywordMode: 'replace' });
        expect(readNaturalFormField('chance', '250')).toEqual({ chance: 100 });
        expect(readNaturalFormField('maxEntries', '0')).toEqual({ maxEntries: 1 });
        expect(readNaturalFormField('repeatAfter', '12.6')).toEqual({ repeatAfter: 13 });
        expect(readNaturalFormField('repeatAfter', '')).toBeNull();
        expect(readNaturalFormField('chance', 'abc')).toBeNull();
        expect(readNaturalFormField('reuseOnSwipe', false)).toEqual({ reuseOnSwipe: false });
        expect(readNaturalFormField('gentleIntroduction', true)).toEqual({ gentleIntroduction: true });
        expect(readNaturalFormField('profileId', '  work ')).toEqual({ profileId: 'work' });
        expect(readNaturalFormField('decisionPreset', 'jev-latest')).toEqual({ decisionPreset: 'jev-latest' });
        expect(readNaturalFormField('version', 2)).toBeNull();
    });

    test('describes the model a choice resolves to', () => {
        const profiles = [{ id: 'p1', name: 'Work', model: 'kimi-k3' }, { id: 'p2', name: 'Bare' }];
        const presets = [{ id: 'jev-latest', shortLabel: 'Jev Latest', model: 'jev-latest' }];
        expect(describeNaturalModel({ modelSource: 'profile' }, { profiles })).toMatchObject({ state: 'choose', source: 'profile' });
        expect(describeNaturalModel({ modelSource: 'profile', profileId: 'p1' }, { profiles })).toEqual({ state: 'ready', source: 'profile', model: 'kimi-k3', name: 'Work' });
        expect(describeNaturalModel({ modelSource: 'profile', profileId: 'p2' }, { profiles })).toMatchObject({ state: 'ready', model: '', name: 'Bare' });
        expect(describeNaturalModel({ modelSource: 'profile', profileId: 'gone' }, { profiles })).toMatchObject({ state: 'missing', name: 'gone' });
        expect(describeNaturalModel({ modelSource: 'decision', decisionPreset: 'jev-latest' }, { presets })).toEqual({ state: 'ready', source: 'decision', model: 'jev-latest', name: 'Jev Latest' });
        expect(describeNaturalModel({ modelSource: 'decision', decisionPreset: 'old' }, { presets })).toMatchObject({ state: 'missing' });
        expect(describeNaturalModel({ modelSource: 'decision' }, { presets })).toMatchObject({ state: 'choose' });
        expect(describeNaturalModel({ modelSource: 'main' }, { mainModel: 'deepseek-v4' })).toEqual({ state: 'ready', source: 'main', model: 'deepseek-v4', name: '' });
        expect(describeNaturalModel({ modelSource: 'main' })).toMatchObject({ state: 'choose', source: 'main' });
    });
});

describe('wiring contracts', () => {
    const html = read('index.html');
    const worldInfo = read('scripts/world-info.js');
    const script = read('script.js');
    const cleanup = read('scripts/lorebook-link-cleanup.js');

    test('the settings form names every field it saves', () => {
        for (const field of ['mode', 'keywordMode', 'chance', 'maxEntries', 'repeatAfter', 'reuseOnSwipe', 'gentleIntroduction', 'modelSource', 'profileId', 'decisionPreset']) {
            expect(html).toContain(`data-natural-field="${field}"`);
        }
        expect(html).toMatch(/<div id="wiNaturalActivation" class="inline-drawer[^"]*">[\s\S]*?<div class="inline-drawer-content" style="display:none">/);
        expect(html).toContain('<input type="radio" name="wi_natural_mode" value="off" data-natural-field="mode" checked />');
    });

    test('the natural settings and the picker load on first use, not at startup', () => {
        expect(html).not.toContain('world-info-natural-ui.js');
        expect(worldInfo).not.toMatch(/^import [^;]*world-info-natural-ui\.js/m);
        expect(script).not.toMatch(/^import [^;]*world-info-natural-ui\.js/m);
        expect(worldInfo).toContain('import(\'./world-info-natural-ui.js\')');
        // The shell restores a remembered open drawer during startup, before initWorldInfo binds its listener.
        expect(worldInfo).toMatch(/\$\(naturalDrawer\)\.on\('inline-drawer-toggle', loadNaturalControls\);\s*const naturalContent = [^\n]*\n\s*if \(naturalContent instanceof HTMLElement && naturalContent\.style\.display !== 'none'\) \{\s*loadNaturalControls\(\);/);
        expect(script).toContain('import(\'./scripts/world-info-natural-ui.js\')');
    });

    test('Link to Lorebook shows the Excluded entries part and keeps its count current', () => {
        expect(html).toMatch(/<div class="character_world_exclusions[^"]*">[\s\S]*character_world_exclusion_count[\s\S]*character_world_exclusions_button/);
        expect(script).toContain('const stopExclusionCount = bindCharacterWorldExclusions(template, chid);');
        expect(script).toContain('stopExclusionCount?.();');
        expect(script).toMatch(/addEventListener\('neconyan:card-exclusions-updated', update\)/);
    });

    test('exclusions follow card, lorebook and entry lifecycle changes', () => {
        expect(worldInfo).toMatch(/event_types\.CHARACTER_RENAMED, \(oldAvatar, newAvatar\) => \{\s*void followCardEntryExclusions\(store => renameCardInExclusions\(store, oldAvatar, newAvatar\)\);/);
        expect(worldInfo).toMatch(/event_types\.CHARACTER_DELETED[\s\S]{0,200}removeCardFromExclusions\(store, avatar\)/);
        expect(worldInfo).toMatch(/await saveWorldInfo\(name, data\);\s*\/\/[^\n]*\n\s*void followCardEntryExclusions\(store => removeEntryFromExclusions\(store, name, uid\)\);/);
        expect(worldInfo).toMatch(/if \(deleteOriginal\) \{\s*\/\/[^\n]*\n\s*void followCardEntryExclusions\(store => moveEntryInCardExclusions\(store, sourceName, entryUidString, targetName, newUid\)\);/);
        expect(worldInfo).toContain('!noSave && scheduleCardExclusionTitleSync(name, uid, data.entries[uid]);');
        expect(cleanup).toMatch(/to === null \? removeBookFromExclusions\(store, from\) : renameBookInExclusions\(store, from, to\)/);
        expect(cleanup).toContain('run: () => rewriteCardExclusions(from, to)');
    });

    test('the stylesheet is deferred and makes the picker a full-screen sheet on phones', () => {
        expect(html).toMatch(/<link href="css\/neconyan-natural-lore\.css\?v=[^"]+" rel="preload" as="style" data-sb-deferred-style data-sb-media="all">/);
        const css = read('css/neconyan-natural-lore.css').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(css).toMatch(/@media \(max-width: 768px\) \{[\s\S]*dialog\.popup\.nn-card-exclusions-dialog \{[^}]*--sb-popup-fills-screen: 1;/);
        expect(css).toMatch(/\.nn-card-exclusion-row \{[^}]*min-height: 44px;/);
        expect(css).not.toMatch(/!important/);
        expect(css).not.toMatch(/(?:transition|animation)\s*:/);
    });
});
