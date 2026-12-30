import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { afterEach, describe, expect, test } from '@jest/globals';
import {
    MODE_FILTERS,
    familyCounts,
    filterEntries,
    groupEntries,
    hasActiveFilters,
    isAnimatedEntry,
    matchesQuery,
    modeCounts,
    modeLabel,
    modeLabelKey,
    randomSlug,
    stepSlug,
} from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/browse.js';
import { FAMILIES, THEMES } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/themes/index.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { installPage } from './localized-page-helpers.js';

const families = [{ id: 'original', label: 'Original' }, ...FAMILIES];
const entries = [
    { slug: 'stock', name: 'Original tracker style', family: 'original', familyLabel: 'Original', mode: 'host' },
    ...THEMES.map(theme => ({ ...theme, familyLabel: FAMILIES.find(family => family.id === theme.family).label })),
];

describe('Regex Agent Themes catalogue', () => {
    test('ships 118 themes with unique slugs and a known family each', () => {
        expect(THEMES).toHaveLength(118);
        expect(new Set(THEMES.map(theme => theme.slug)).size).toBe(THEMES.length);
        const familyIds = new Set(FAMILIES.map(family => family.id));
        expect(THEMES.filter(theme => !familyIds.has(theme.family))).toEqual([]);
    });

    test('every animated theme has a matching keyframe in the stylesheet', async () => {
        const { readFileSync } = await import('node:fs');
        const css = readFileSync(new URL('../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/style.css', import.meta.url), 'utf8');
        const animated = THEMES.filter(isAnimatedEntry);
        expect(animated.length).toBeGreaterThanOrEqual(26);
        for (const theme of animated) {
            expect(css).toContain(`[data-rat-motion='${theme.motion}'][data-rat-part='root']`);
            expect(css).toContain(`@keyframes rat-${theme.motion} {`);
        }
    });
});

describe('Regex Agent Themes browse helpers', () => {
    test('the animated filter crosses families and only keeps themes with motion', () => {
        const animated = filterEntries(entries, { mode: 'animated' });
        expect(animated.length).toBe(THEMES.filter(theme => theme.motion).length);
        expect(animated.every(isAnimatedEntry)).toBe(true);
        expect(animated.some(entry => entry.mode === 'light')).toBe(true);
        expect(animated.some(entry => entry.mode === 'dark')).toBe(true);
    });

    test('search matches name, slug, family, colour and motion words, all terms required', () => {
        const rain = entries.find(entry => entry.slug === 'rain-on-glass');
        expect(matchesQuery(rain, 'RAIN')).toBe(true);
        expect(matchesQuery(rain, 'rain-on')).toBe(true);
        expect(matchesQuery(rain, 'animated dark')).toBe(true);
        expect(matchesQuery(rain, 'animated light')).toBe(false);
        expect(matchesQuery(entries.find(entry => entry.slug === 'herbarium'), 'botanical')).toBe(true);
        expect(matchesQuery(rain, '   ')).toBe(true);
    });

    test('counts ignore their own filter so every chip and family shows what it would reveal', () => {
        const modes = modeCounts(entries, { family: 'all', query: '' });
        expect(modes.get('all')).toBe(entries.length);
        expect(modes.get('dark') + modes.get('light') + modes.get('adaptive')).toBe(entries.length - 1);
        expect(MODE_FILTERS.map(filter => filter.id)).toEqual(['all', 'dark', 'light', 'animated', 'adaptive', 'custom']);

        const darkFamilies = familyCounts(entries, { mode: 'dark', query: '' });
        const darkTotal = [...darkFamilies.values()].reduce((sum, count) => sum + count, 0);
        expect(darkTotal).toBe(modes.get('dark'));
        expect(darkFamilies.has('original')).toBe(false);
    });

    test('groups follow family order and keep each family in catalogue order', () => {
        const groups = groupEntries(filterEntries(entries, { mode: 'light' }), families);
        const order = families.map(family => family.id);
        const ids = groups.map(group => group.id);
        expect(ids).toEqual([...ids].sort((left, right) => order.indexOf(left) - order.indexOf(right)));
        const cute = groups.find(group => group.id === 'cute');
        const catalogueOrder = THEMES.filter(theme => theme.family === 'cute' && theme.mode === 'light').map(theme => theme.slug);
        expect(cute.entries.map(entry => entry.slug)).toEqual(catalogueOrder);
        expect(cute.label).toBe('Cute & Soft');
    });

    test('stepping wraps at both ends and enters a filter from outside it', () => {
        const ordered = [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }];
        expect(stepSlug(ordered, 'a', 1)).toBe('b');
        expect(stepSlug(ordered, 'c', 1)).toBe('a');
        expect(stepSlug(ordered, 'a', -1)).toBe('c');
        expect(stepSlug(ordered, 'zzz', 1)).toBe('a');
        expect(stepSlug(ordered, 'zzz', -1)).toBe('c');
        expect(stepSlug([], 'a', 1)).toBe('a');
    });

    test('surprise never returns the theme already on screen when another exists', () => {
        const ordered = [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }];
        expect(randomSlug(ordered, 'a', () => 0)).toBe('b');
        expect(randomSlug(ordered, 'a', () => 0.999)).toBe('c');
        expect(randomSlug([{ slug: 'a' }], 'a', () => 0.5)).toBe('a');
    });

    test('clear filters only appears when something is filtered', () => {
        expect(hasActiveFilters({ family: 'all', mode: 'all', query: '' })).toBe(false);
        expect(hasActiveFilters({ family: 'all', mode: 'all', query: '  ' })).toBe(false);
        expect(hasActiveFilters({ family: 'cute', mode: 'all', query: '' })).toBe(true);
        expect(hasActiveFilters({ family: 'all', mode: 'animated', query: '' })).toBe(true);
        expect(hasActiveFilters({ family: 'all', mode: 'all', query: 'moss' })).toBe(true);
    });
});

describe('the colour mode captions of the gallery', () => {
    let page;
    afterEach(() => page.remove());

    const german = {
        dictionary: {
            All: 'Alle', Dark: 'Dunkel', Light: 'Leicht', Animated: 'Animiert', Original: 'Urfassung', Custom: 'Eigene',
            'Cute & Soft': 'Süß & sanft', 'Themes: ${0}': 'Themen: ${0}',
            '${0} of ${1}': '${0} von ${1}', 'Not in this filter, ${0} shown': 'Nicht in diesem Filter, ${0} angezeigt',
        },
        scoped: { 'scoped.theme_tone.light': 'Hell' },
    };
    const source = readFileSync(new URL('../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/ui.js', import.meta.url), 'utf8');
    const functionSource = name => source.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}$`, 'm'))[0];
    const cute = mode => entries.find(entry => entry.family === 'cute' && entry.mode === mode && !isAnimatedEntry(entry));
    const light = cute('light');
    const dark = cute('dark');
    const animated = { ...light, motion: 'drift' };
    const animatedFamily = { ...animated, family: 'animated', familyLabel: 'Animated' };
    // A person's own theme, named like an app caption.
    const own = { slug: 'own', name: 'Dark', family: 'custom', familyLabel: 'Custom', mode: 'light' };

    /** The real gallery parts from ui.js, after the page's own translation pass. */
    function gallery(tables, { loaded = true, shown = [light, dark], ordered = entries } = {}) {
        page = installPage(tables);
        const translate = loaded ? page.translate : text => text;
        const settings = { theme: 'stock', customThemes: {}, options: {} };
        const context = vm.createContext({
            document: page.document, translate, getContext: () => ({ translate }), formatLocaleSlots,
            t: (strings, ...values) => formatLocaleSlots(translate(strings.reduce((text, part, index) => `${text}\${${index - 1}}${part}`)), ...values),
            MODE_FILTERS, familyCounts, isAnimatedEntry, modeCounts, modeLabel, modeLabelKey, randomSlug, stepSlug,
            uiState: { family: 'all', mode: 'all', query: '' }, PREVIEW_KEYS: {}, ARCHETYPE_LABELS: {},
            browseSearchInput: () => page.document.createElement('input'), mountPreview() {}, scheduleThumbnail() {},
        });
        const names = ['el', 'button', 'modeCaption', 'themeApplyLabel', 'select', 'staticDisable', 'renderBrowseFilters', 'renderPreviewStage', 'renderThemeCard'];
        vm.runInContext(names.map(functionSource).join('\n'), context);

        const root = page.document.createElement('div');
        root.append(
            context.renderBrowseFilters(settings, entries, families, page.document.createElement('div')),
            ...shown.flatMap(entry => [context.renderPreviewStage(settings, entry, ordered), context.renderThemeCard(settings, entry)]),
        );
        page.localize(root);
        const chips = root.all(node => node.className.includes('rat-chip') && node.tagName === 'BUTTON');
        return {
            chips: chips.map(node => node.childNodes.at(-2).textContent),
            chipNames: chips.map(node => node.getAttribute('aria-label')),
            cards: root.all(node => node.className === 'rat-card-mode').map(node => node.textContent),
            details: root.all(node => node.className === 'rat-stage-meta').map(node => node.textContent),
            titles: root.all(node => node.getAttribute('id') === 'rat_selected_theme_name').map(node => node.textContent),
            positions: root.all(node => node.className === 'rat-stage-position').map(node => node.textContent),
        };
    }

    const counts = modeCounts(entries);

    test('the filter says bright, not "not strong", on screen and to a screen reader', () => {
        const { chips, chipNames } = gallery(german);
        expect(chips.slice(0, 4)).toEqual(['Alle', 'Dunkel', 'Hell', 'Animiert']);
        expect(chipNames.slice(1, 3)).toEqual([`Dunkel. Themen: ${counts.get('dark')}`, `Hell. Themen: ${counts.get('light')}`]);
    });

    test('a card says bright, not "not strong"', () => {
        expect(gallery(german).cards).toEqual(['Hell', 'Dunkel']);
    });

    const allKinds = [light, dark, animated, animatedFamily, entries[0], own];

    test('the line under the preview title is translated part by part, and a person\'s theme name is not', () => {
        const { details, titles } = gallery(german, { shown: allKinds });
        expect(details).toEqual([
            'Hell · Süß & sanft', 'Dunkel · Süß & sanft', 'Hell · Süß & sanft · Animiert', 'Hell · Animiert', 'Urfassung', 'Hell · Eigene',
        ]);
        expect(titles.at(-1)).toBe('Dark');
    });

    test('the place in the list is translated, inside and outside the filter', () => {
        expect(gallery(german, { shown: [light, dark], ordered: [light, animatedFamily] }).positions)
            .toEqual(['1 von 2', 'Nicht in diesem Filter, 2 angezeigt']);
    });

    test('the filter and a card also say bright when the gallery was built before the language loaded', () => {
        const { chips, cards } = gallery(german, { loaded: false });
        expect(chips[2]).toBe('Hell');
        expect(cards).toEqual(['Hell', 'Dunkel']);
    });

    test('the English stays, and search still finds the English word only', () => {
        const { chips, chipNames, cards } = gallery({ dictionary: {}, scoped: {} });
        const { details, positions } = gallery({ dictionary: {}, scoped: {} }, { shown: allKinds, ordered: [light, animatedFamily] });
        expect(chips).toEqual(['All', 'Dark', 'Light', 'Animated', 'Adaptive']);
        expect(chipNames[2]).toBe(`Light. Themes: ${counts.get('light')}`);
        expect(cards).toEqual(['Light', 'Dark']);
        expect(details).toEqual([
            'Light · Cute & Soft', 'Dark · Cute & Soft', 'Light · Cute & Soft · Animated', 'Light · Animated', 'Original', 'Light · Custom',
        ]);
        expect(positions.slice(0, 2)).toEqual(['1 of 2', 'Not in this filter, 2 shown']);
        expect(matchesQuery(light, 'light')).toBe(true);
        expect(matchesQuery(light, 'hell')).toBe(false);
    });
});
