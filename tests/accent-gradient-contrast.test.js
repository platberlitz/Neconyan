import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ACCENT_GRADIENT_LIFT_TARGET,
    ACCENT_GRADIENT_MIN_CONTRAST,
    ACCENT_GRADIENT_PRIMARY_SHARE,
    ACCENT_GRADIENT_SECONDARY_SHARE,
    ACCENT_TEXT_MIN_CONTRAST,
    ACCENT_TEXT_TARGET_CONTRAST,
    getAccentPastelChannels,
    getAccentTextChannels,
    getContrastRatioFromChannels,
    mixColorChannels,
    readPaintedColorOver,
    syncAccentTextToken,
} from '../public/scripts/accent-gradient-contrast.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const powerUserSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'power-user.js'), 'utf8');
const neconyanTabsSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'neconyan-tabs.js'), 'utf8');
const neconyanCss = readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan.css'), 'utf8');

const channels = value => value.match(/\d+/g).slice(0, 3).map(Number);

// The label on the gradient is --neco-charcoal over --neco-cream, per Calico tone.
const tones = {
    light: { cream: [243, 230, 209], label: [48, 51, 49] },
    dark: { cream: [244, 234, 215], label: [20, 21, 20] },
};

const seeds = [...powerUserSource.matchAll(/name: '([^']+)', quote_text_color: '([^']+)', underline_text_color: '([^']+)'/g)]
    .map(([, name, quote, underline]) => ({ name, primary: channels(quote), secondary: channels(underline) }));

const stopsOf = (seed, cream, label) => [
    [seed.primary, ACCENT_GRADIENT_PRIMARY_SHARE],
    [seed.secondary, ACCENT_GRADIENT_SECONDARY_SHARE],
].map(([accent, share]) => ({ share, raw: mixColorChannels(cream, accent, share), pastel: getAccentPastelChannels(accent, cream, label, share) }));

describe('accent gradient pastels', () => {
    test('reads the seeded Accent Profiles', () => {
        expect(seeds.length).toBeGreaterThanOrEqual(68);
        expect(seeds.map(seed => seed.name)).toEqual(expect.arrayContaining(['Warm Signal', 'Plum Wine', 'Mint Glass', 'Warning Tape', 'Espresso']));
        expect(seeds.find(seed => seed.name === 'Warning Tape')).toEqual({ name: 'Warning Tape', primary: [250, 204, 21], secondary: [23, 23, 23] });
    });

    test('keeps the accent share of a gradient stop', () => {
        // color-mix(in srgb, accent 72%, cream) keeps 72% of the accent and takes the rest from cream.
        expect(mixColorChannels([243, 230, 209], [23, 23, 23], 0.72)).toEqual([85, 81, 75]);
        expect(mixColorChannels([243, 230, 209], [126, 34, 206], 0.4)).toEqual([196, 152, 208]);
    });

    test('washes a dark accent only as far as the label needs', () => {
        const { cream, label } = tones.light;
        const accent = [23, 23, 23];
        const pastel = getAccentPastelChannels(accent, cream, label, ACCENT_GRADIENT_SECONDARY_SHARE);

        expect(getContrastRatioFromChannels(mixColorChannels(cream, accent, ACCENT_GRADIENT_SECONDARY_SHARE), label)).toBeLessThan(4.5);
        const stop = mixColorChannels(cream, pastel, ACCENT_GRADIENT_SECONDARY_SHARE);
        expect(getContrastRatioFromChannels(stop, label)).toBeGreaterThanOrEqual(ACCENT_GRADIENT_LIFT_TARGET);

        // One step less cream falls below the lift target, so this is the lightest wash that keeps the label readable.
        const step = Array.from({ length: 100 }, (_, index) => mixColorChannels(accent, cream, (index + 1) / 100))
            .findIndex(candidate => candidate.join() === pastel.join()) + 1;
        expect(step).toBeGreaterThan(1);
        const looser = mixColorChannels(accent, cream, (step - 1) / 100);
        expect(getContrastRatioFromChannels(mixColorChannels(cream, looser, ACCENT_GRADIENT_SECONDARY_SHARE), label)).toBeLessThan(ACCENT_GRADIENT_LIFT_TARGET);
    });

    test('leaves a stop that already meets the design minimum alone', () => {
        // Black Cherry on Calico Dark stops short of the lift target but clears 4.5:1, so it keeps its colour.
        const { cream, label } = tones.dark;
        const accent = channels('rgba(148, 58, 95, 1)');
        const raw = mixColorChannels(cream, accent, ACCENT_GRADIENT_SECONDARY_SHARE);
        expect(getContrastRatioFromChannels(raw, label)).toBeGreaterThanOrEqual(ACCENT_GRADIENT_MIN_CONTRAST);
        expect(getContrastRatioFromChannels(raw, label)).toBeLessThan(ACCENT_GRADIENT_LIFT_TARGET);
        expect(getAccentPastelChannels(accent, cream, label, ACCENT_GRADIENT_SECONDARY_SHARE)).toBeNull();
    });

    test('returns a passing accent untouched', () => {
        for (const { cream, label } of Object.values(tones)) {
            expect(getAccentPastelChannels([126, 34, 206], cream, label, ACCENT_GRADIENT_PRIMARY_SHARE)).toBeNull();
            expect(getAccentPastelChannels([216, 180, 254], cream, label, ACCENT_GRADIENT_SECONDARY_SHARE)).toBeNull();
            expect(getAccentPastelChannels([110, 231, 183], cream, label, ACCENT_GRADIENT_PRIMARY_SHARE)).toBeNull();
            expect(getAccentPastelChannels([167, 243, 208], cream, label, ACCENT_GRADIENT_SECONDARY_SHARE)).toBeNull();
        }
    });

    test('gives up when cream would not help or the input is unusable', () => {
        const { cream } = tones.light;
        // A label lighter than cream gets worse the more cream is mixed in.
        expect(getAccentPastelChannels([0, 0, 0], cream, [255, 255, 255], 0.72)).toBeNull();
        // The label sits close to cream: cream is the lightest stop possible, so it is the best on offer.
        expect(getAccentPastelChannels([0, 0, 0], cream, [120, 120, 120], 0.72)).toEqual(cream);
        expect(getAccentPastelChannels(null, cream, [48, 51, 49], 0.72)).toBeNull();
        expect(getAccentPastelChannels([0, 0, 0], null, [48, 51, 49], 0.72)).toBeNull();
        expect(getAccentPastelChannels([0, 0, 0], cream, undefined, 0.72)).toBeNull();
    });

    for (const [tone, { cream, label }] of Object.entries(tones)) {
        test(`every Accent Profile keeps the Open label readable on Calico ${tone}`, () => {
            const lifted = new Set();
            for (const seed of seeds) {
                // The first stop takes 14% of the accent and always clears the label.
                expect(getContrastRatioFromChannels(mixColorChannels(cream, seed.primary, 0.14), label)).toBeGreaterThanOrEqual(4.5);
                for (const { share, raw, pastel } of stopsOf(seed, cream, label)) {
                    const needsLift = getContrastRatioFromChannels(raw, label) < ACCENT_GRADIENT_MIN_CONTRAST;
                    expect(pastel !== null).toBe(needsLift);
                    if (needsLift) {
                        lifted.add(seed.name);
                    }
                    const effectiveStop = pastel ? mixColorChannels(cream, pastel, share) : raw;
                    const minimum = needsLift ? ACCENT_GRADIENT_LIFT_TARGET : ACCENT_GRADIENT_MIN_CONTRAST;
                    expect(getContrastRatioFromChannels(effectiveStop, label)).toBeGreaterThanOrEqual(minimum);
                }
            }
            expect([...lifted]).toEqual(expect.arrayContaining([
                'Warning Tape', 'Deep Sea Lure', 'Cryptid Spotting', 'Kintsugi', 'Acid Wash Denim', 'Oxblood', 'Amber Fossil', 'Neon Requiem',
            ]));
            for (const name of ['Warm Signal', 'Plum Wine', 'Mint Glass', 'Story Moss', 'Bluebell']) {
                expect(lifted.has(name)).toBe(false);
            }
            expect([...lifted]).toEqual([...lifted].sort((a, b) => seeds.findIndex(seed => seed.name === a) - seeds.findIndex(seed => seed.name === b)));
            expect(lifted.size).toBe(tone === 'light' ? 22 : 8);
            expect(lifted.has('Midnight Ink')).toBe(tone === 'light');
        });
    }

    test('wires the pastels into the accent gradient and refreshes them with the accent', () => {
        expect(powerUserSource).toContain('syncNeconyanPaletteAttribute();\n    applyAccentPastelTokens();');
        expect(powerUserSource).toContain('if (!skipPastelTokens && (!type || type === \'quote\' || type === \'underline\')) {\n        applyAccentPastelTokens();\n    }');
        expect(powerUserSource).toContain('[\'--neco-accent-pastel\', \'--neco-ginger\', ACCENT_GRADIENT_PRIMARY_SHARE],');
        expect(powerUserSource).toContain('[\'--neco-accent-secondary-pastel\', \'--neco-accent-secondary\', ACCENT_GRADIENT_SECONDARY_SHARE],');
        expect(neconyanCss).toContain('var(--neco-accent-pastel, var(--neco-ginger)) 40%, var(--neco-cream)) 55%');
        expect(neconyanCss).toContain('var(--neco-accent-secondary-pastel, var(--neco-accent-secondary)) 72%, var(--neco-cream))');
        expect(powerUserSource).toContain('if (!skipPastelTokens && (type === \'chatTint\' || type === \'blurTint\' || type === \'userMesBlurTint\')) {\n        syncAccentTextToken();\n    }');
        expect(powerUserSource).toContain('syncAccentTextToken(bodyStyle);');
        expect(neconyanTabsSource).toContain('syncAccentTextToken();');
        expect(neconyanCss).toContain('body.neconyan:not(.sbterm) :is(a:not(.menu_button, .right_menu_button, .sb-nav-item, .paginationjs-pages a, .interactable), code:not(pre code))');
        expect(neconyanCss).toContain('color: var(--neco-accent-text, var(--neco-ginger));');
    });
});

describe('inline link and code accent text contrast', () => {
    const calicoLightSurfaces = [
        [255, 250, 240], // #fffaf0 assistant surface
        [247, 226, 195], // #f7e2c3 user surface
        mixColorChannels([255, 250, 240], [246, 242, 232], 0.7), // code chip on assistant
        mixColorChannels([247, 226, 195], [246, 242, 232], 0.7), // code chip on user
    ];
    const calicoDarkSurfaces = [
        [36, 36, 32], // #242420 assistant surface
        [48, 43, 37], // #302b25 user surface
        mixColorChannels([36, 36, 32], [22, 23, 22], 0.7), // code chip on assistant
        mixColorChannels([48, 43, 37], [22, 23, 22], 0.7), // code chip on user
    ];

    test('leaves already-passing accents unchanged (returns null)', () => {
        expect(getAccentTextChannels([143, 79, 34], calicoLightSurfaces)).toBeNull();
        expect(getAccentTextChannels([214, 146, 112], calicoDarkSurfaces)).toBeNull();
        expect(getAccentTextChannels([110, 231, 183], calicoDarkSurfaces)).toBeNull();
        expect(getAccentTextChannels([126, 34, 206], calicoLightSurfaces)).toBeNull();
        expect(getAccentTextChannels([250, 204, 21], calicoDarkSurfaces)).toBeNull();
    });

    test('darkens pale accents on light themes and lightens dark accents on dark themes to >= 4.6:1', () => {
        const mintOnLight = getAccentTextChannels([110, 231, 183], calicoLightSurfaces);
        expect(mintOnLight).not.toBeNull();
        for (const surface of calicoLightSurfaces) {
            expect(getContrastRatioFromChannels(mintOnLight, surface)).toBeGreaterThanOrEqual(ACCENT_TEXT_TARGET_CONTRAST);
        }

        const warningOnLight = getAccentTextChannels([250, 204, 21], calicoLightSurfaces);
        expect(warningOnLight).not.toBeNull();
        for (const surface of calicoLightSurfaces) {
            expect(getContrastRatioFromChannels(warningOnLight, surface)).toBeGreaterThanOrEqual(ACCENT_TEXT_TARGET_CONTRAST);
        }

        const plumOnDark = getAccentTextChannels([126, 34, 206], calicoDarkSurfaces);
        expect(plumOnDark).not.toBeNull();
        for (const surface of calicoDarkSurfaces) {
            expect(getContrastRatioFromChannels(plumOnDark, surface)).toBeGreaterThanOrEqual(ACCENT_TEXT_TARGET_CONTRAST);
        }
    });

    test('returns null on invalid inputs', () => {
        expect(getAccentTextChannels(null, calicoLightSurfaces)).toBeNull();
        expect(getAccentTextChannels([110, 231, 183], [])).toBeNull();
    });

    test('guarantees >= 4.5:1 across every shipped accent profile seed on both Calico Light and Calico Dark', () => {
        expect(seeds.length).toBeGreaterThan(20);
        for (const seed of seeds) {
            for (const surfaces of [calicoLightSurfaces, calicoDarkSurfaces]) {
                const adjusted = getAccentTextChannels(seed.primary, surfaces) ?? seed.primary;
                for (const surface of surfaces) {
                    expect(getContrastRatioFromChannels(adjusted, surface)).toBeGreaterThanOrEqual(ACCENT_TEXT_MIN_CONTRAST);
                }
            }
        }
    });

    test('readPaintedColorOver composites translucent surfaces over backdrop', () => {
        expect(readPaintedColorOver('rgb(255, 250, 240)')).toEqual([255, 250, 240]);
        expect(readPaintedColorOver('rgba(0, 0, 0, 0)', [246, 242, 232])).toEqual([246, 242, 232]);
        expect(readPaintedColorOver('rgba(255, 255, 255, 0.5)', [0, 0, 0])).toEqual([128, 128, 128]);
    });

    test('syncAccentTextToken sets, preserves, and removes --neco-accent-text without redundant writes', () => {
        const stored = new Map();
        const writes = [];
        const removals = [];
        const originalDocument = global.document;
        global.document = {
            documentElement: {
                dataset: {},
                style: {
                    getPropertyValue: name => stored.get(name) ?? '',
                    setProperty: (name, value) => {
                        stored.set(name, value);
                        writes.push([name, value]);
                    },
                    removeProperty: name => {
                        stored.delete(name);
                        removals.push(name);
                    },
                },
            },
            body: {},
        };

        try {
            const makeStyle = values => ({ getPropertyValue: name => values[name] ?? '' });

            syncAccentTextToken(makeStyle({
                '--neco-canvas': 'rgb(246, 242, 232)',
                '--SmartThemeBlurTintColor': 'rgb(246, 242, 232)',
                '--neco-surface': 'rgb(255, 250, 240)',
                '--neco-user': 'rgb(247, 226, 195)',
                '--neco-ginger': 'rgb(110, 231, 183)',
            }));
            expect(writes).toHaveLength(1);
            expect(writes[0][0]).toBe('--neco-accent-text');
            const adjustedChannels = writes[0][1].match(/\d+/g).map(Number);
            expect(getContrastRatioFromChannels(adjustedChannels, [255, 250, 240])).toBeGreaterThanOrEqual(ACCENT_TEXT_TARGET_CONTRAST);
            expect(getContrastRatioFromChannels(adjustedChannels, [247, 226, 195])).toBeGreaterThanOrEqual(ACCENT_TEXT_TARGET_CONTRAST);

            // Calling again with identical style skips redundant setProperty.
            syncAccentTextToken(makeStyle({
                '--neco-canvas': 'rgb(246, 242, 232)',
                '--SmartThemeBlurTintColor': 'rgb(246, 242, 232)',
                '--neco-surface': 'rgb(255, 250, 240)',
                '--neco-user': 'rgb(247, 226, 195)',
                '--neco-ginger': 'rgb(110, 231, 183)',
            }));
            expect(writes).toHaveLength(1);

            // Switching to an already-passing accent removes --neco-accent-text.
            syncAccentTextToken(makeStyle({
                '--neco-canvas': 'rgb(246, 242, 232)',
                '--SmartThemeBlurTintColor': 'rgb(246, 242, 232)',
                '--neco-surface': 'rgb(255, 250, 240)',
                '--neco-user': 'rgb(247, 226, 195)',
                '--neco-ginger': 'rgb(143, 79, 34)',
            }));
            expect(removals).toEqual(['--neco-accent-text']);
            expect(stored.has('--neco-accent-text')).toBe(false);
        } finally {
            global.document = originalDocument;
        }
    });
});
