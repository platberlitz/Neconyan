import { afterEach, describe, expect, test } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createUiThemePicker, deriveUiThemePreview, identifyShippedUiTheme, uiThemeCaption } from '../public/scripts/neconyan-ui-theme-picker.js';
import { contrastRatio } from '../public/scripts/theme-contrast.js';
import { installPage } from './localized-page-helpers.js';

const directory = new URL('../default/content/themes/', import.meta.url);
const themes = readdirSync(directory).filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(new URL(name, directory), 'utf8')));

describe('automatic UI theme previews', () => {
    test('only a verified copy of the shipped Sage record projects its theme caption', () => {
        const stock = themes.find(theme => theme.name === 'Sage');
        const reordered = Object.fromEntries(Object.entries(stock).reverse());
        const translate = (source, key) => key === 'scoped.ui_theme.sage' ? 'HerbFixture' : source;
        const digest = text => createHash('sha256').update(text).digest('hex');
        for (const record of [stock, reordered]) {
            identifyShippedUiTheme(record, digest);
            expect(uiThemeCaption(record, translate)).toBe('HerbFixture');
        }
        for (const record of [{ name: 'Sage' }, { ...stock, custom_css: '' }, { ...stock, custom: true }]) {
            identifyShippedUiTheme(record, digest);
            expect(uiThemeCaption(record, translate)).toBe('Sage');
        }
    });

    test('every bundled theme has a usable palette and tone', () => {
        expect(themes.length).toBeGreaterThan(180);
        for (const theme of themes) {
            const preview = deriveUiThemePreview(theme);
            for (const field of ['surface', 'chat', 'ink', 'accent', 'secondary']) {
                expect(preview[field]).toMatch(/^(?:rgba?\(|#[a-f\d]+)/i);
            }
            expect(['dark', 'light']).toContain(preview.tone);
        }
    });

    test.each([
        ['Neconyan Calico Dark', 'dark'], ['Neconyan Calico', 'light'], ['AMOLED Black', 'dark'],
    ])('%s has the expected tone', (name, tone) => {
        expect(deriveUiThemePreview(themes.find(theme => theme.name === name)).tone).toBe(tone);
    });

    test('AMOLED surfaces remain black', () => {
        const preview = deriveUiThemePreview(themes.find(theme => theme.name === 'AMOLED Black'));
        expect(preview.surface).toBe('rgb(0, 0, 0)');
        expect(preview.chat).toBe('rgb(0, 0, 0)');
    });

    test('arbitrary imported colours are resolved without mutating the theme', () => {
        const theme = Object.freeze({
            name: 'My imported palette', blur_tint_color: 'rgba(20, 40, 60, 0.2)',
            main_text_color: 'rgb(20, 30, 40)', quote_text_color: 'rgb(50, 60, 70)',
            underline_text_color: 'rgb(60, 70, 80)', border_color: 'rgb(50, 50, 50)',
        });
        const preview = deriveUiThemePreview(theme);
        expect(preview.surface).toBe('rgb(20, 25, 28)');
        expect(preview.tone).toBe('dark');
        expect(contrastRatio(preview.ink, preview.chat)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(preview.accent, preview.chat)).toBeGreaterThanOrEqual(4.5);
        const changed = deriveUiThemePreview({ ...theme, blur_tint_color: 'rgb(250, 245, 240)' });
        expect(changed.tone).toBe('light');
        expect(changed.surface).not.toBe(preview.surface);
    });
});

describe('the tone captions of the theme picker', () => {
    let page;
    afterEach(() => page.remove());

    const german = {
        dictionary: { All: 'Alle', Dark: 'Dunkel', Light: 'Leicht' },
        scoped: { 'scoped.theme_tone.light': 'Hell' },
    };
    const shown = [themes.find(theme => theme.name === 'Neconyan Calico Dark'), themes.find(theme => theme.name === 'Neconyan Calico')];

    /** The captions after the page's own translation pass. */
    function captions(tables, { loaded = true } = {}) {
        page = installPage(tables);
        const host = page.document.createElement('div');
        createUiThemePicker(host, { onSelect() {}, translate: loaded ? page.translate : text => text }).update(shown, 'Neconyan Calico');
        page.localize(host);
        const filters = host.all(node => node.className === 'nn-ui-theme-filter');
        return {
            filters: filters.map(node => node.textContent),
            values: filters.map(node => node.dataset.tone),
            cards: host.all(node => node.className === 'nn-ui-theme-meta').map(node => node.childNodes[0].textContent),
        };
    }

    test.each([
        ['after the language has loaded', true],
        ['before the language has loaded', false],
    ])('say bright, not "not strong", when the picker is built %s', (_, loaded) => {
        const { filters, values, cards } = captions(german, { loaded });
        expect(filters).toEqual(['Alle', 'Dunkel', 'Hell']);
        expect(cards).toEqual(['Dunkel', 'Hell']);
        expect(values).toEqual(['all', 'dark', 'light']);
    });

    test('keep their English', () => {
        const { filters, cards } = captions({ dictionary: {}, scoped: {} });
        expect(filters).toEqual(['All', 'Dark', 'Light']);
        expect(cards).toEqual(['Dark', 'Light']);
    });
});
