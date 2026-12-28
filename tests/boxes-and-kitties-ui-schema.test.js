import { describe, expect, it } from '@jest/globals';

import {
    CAST_LABELS,
    DEFAULT_DESKTOP_PRESET,
    DEFAULT_PHONE_PRESET,
    LEGACY_PRESET_MAP,
    PERF_NOTE,
    PRESET_CAST,
    PRESET_LABELS,
    PRESET_STYLES,
    PRESET_SUMMARIES,
    UI_FIELDS,
    UI_GROUPS,
    UI_PRESETS,
    applyPerfCaps,
    checkProfileName,
    checkUi,
    defaultUi,
    isCustomised,
    normalizePreset,
    normalizeUiProfile,
    oddsBand,
    presetForDevice,
    presetValues,
    resetGroup,
    resolveUi,
    safeUi,
} from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { checkUiProfileFile } from '../src/boxes-and-kitties/ui-profile-file.js';

function codeOf(task) {
    try {
        task();
    } catch (error) {
        return error.code;
    }
    return null;
}

function validValue(rule) {
    if (rule.kind === 'boolean') return [true, false];
    if (rule.kind === 'choice') return [...rule.values];
    return [rule.min, rule.max, ...rule.words];
}

describe('Table Studio schema', () => {
    it('ships nine presets with labels, summaries and every group filled', () => {
        expect(UI_PRESETS).toEqual([
            'phantom-stage',
            'cinema-dock',
            'standing-stage',
            'casebook-column',
            'pantheon-plaque',
            'classic-adv',
            'nvl-overlay',
            'storybook-folio',
            'tactical-minimal',
        ]);
        expect(DEFAULT_DESKTOP_PRESET).toBe('storybook-folio');
        expect(DEFAULT_PHONE_PRESET).toBe('phantom-stage');
        for (const preset of UI_PRESETS) {
            expect(PRESET_LABELS[preset]).toEqual(expect.any(String));
            expect(PRESET_SUMMARIES[preset]).toEqual(expect.any(String));
            expect(PRESET_STYLES[preset]).toEqual(expect.any(String));
            expect(CAST_LABELS[PRESET_CAST[preset].desktop]).toEqual(expect.any(String));
            expect(CAST_LABELS[PRESET_CAST[preset].phone]).toEqual(expect.any(String));
            const values = presetValues(preset);
            for (const group of UI_GROUPS) {
                expect(Object.keys(values[group]).sort()).toEqual(Object.keys(UI_FIELDS[group]).sort());
                for (const [key, value] of Object.entries(values[group])) {
                    expect(codeOf(() => checkUi({ preset, overrides: { [group]: { [key]: value } } }))).toBeNull();
                }
            }
            expect(values.widgets.rerollCounter).not.toBe('hidden');
            expect(values.plaques.speech).not.toBe('hidden');
        }
    });

    it('migrates legacy preset names cleanly in normalizeUiProfile and checkUi', () => {
        expect(LEGACY_PRESET_MAP).toEqual({
            'cinematic-stage': 'cinema-dock',
            'visual-novel': 'cinema-dock',
            'chronicle-book': 'casebook-column',
            'full-bleed-table': 'standing-stage',
            'full-bleed': 'standing-stage',
        });
        expect(normalizePreset('cinematic-stage')).toBe('cinema-dock');
        expect(normalizePreset('chronicle-book')).toBe('casebook-column');
        expect(normalizePreset('full-bleed-table')).toBe('standing-stage');
        expect(normalizePreset('visual-novel')).toBe('cinema-dock');
        expect(normalizePreset('full-bleed')).toBe('standing-stage');

        const migrated = normalizeUiProfile({ preset: 'chronicle-book', overrides: { stage: { scrim: 40 } } });
        expect(migrated.preset).toBe('casebook-column');
        expect(migrated.desktopPreset).toBe('casebook-column');
        expect(migrated.phonePreset).toBe('casebook-column');
        expect(migrated.overrides).toEqual({ stage: { scrim: 40 } });

        const untouchedDefault = normalizeUiProfile({ preset: 'storybook-folio', overrides: {} });
        expect(untouchedDefault.desktopPreset).toBe('storybook-folio');
        expect(untouchedDefault.phonePreset).toBe('phantom-stage');

        const split = checkUi({
            desktopPreset: 'pantheon-plaque',
            phonePreset: 'casebook-column',
            overrides: { stage: { scrim: 45 } },
            phoneOverrides: { type: { size: 15 } },
        });
        expect(presetForDevice(split, 'desktop')).toBe('pantheon-plaque');
        expect(presetForDevice(split, 'phone')).toBe('casebook-column');
        expect(resolveUi(split, { device: 'desktop' }).stage.scrim).toBe(45);
        expect(resolveUi(split, { device: 'phone' }).type.size).toBe(15);
        expect(codeOf(() => checkUi({ phoneOverrides: { widgets: { rerollCounter: 'hidden' } } }))).toBe('bad_ui_value');
    });

    it('accepts every listed value of every key', () => {
        for (const group of UI_GROUPS) {
            for (const [key, rule] of Object.entries(UI_FIELDS[group])) {
                for (const value of validValue(rule)) {
                    const ui = checkUi({ preset: 'storybook-folio', overrides: { [group]: { [key]: value } } });
                    expect(resolveUi(ui)[group][key]).toEqual(value);
                }
            }
        }
    });

    it('refuses unknown keys at any depth', () => {
        expect(codeOf(() => checkUi({ preset: 'storybook-folio', extra: 1 }))).toBe('unknown_field');
        expect(codeOf(() => checkUi({ overrides: { layout: {} } }))).toBe('unknown_field');
        expect(codeOf(() => checkUi({ overrides: { stage: { blur: 4 } } }))).toBe('unknown_field');
    });

    it('refuses values off the list and wrong types', () => {
        expect(codeOf(() => checkUi({ preset: 'comic' }))).toBe('bad_ui_value');
        expect(codeOf(() => checkUi({ schema: 'bk.ui/2' }))).toBe('bad_ui_value');
        expect(codeOf(() => checkUi({ overrides: { stage: { vignette: 'yes' } } }))).toBe('bad_ui_value');
        expect(codeOf(() => checkUi({ overrides: { stage: { scrim: '40' } } }))).toBe('bad_ui_value');
        expect(codeOf(() => checkUi({ overrides: { type: { size: 'huge' } } }))).toBe('bad_ui_value');
        expect(codeOf(() => checkUi({ profileId: '../etc' }))).toBe('bad_ui_value');
        expect(codeOf(() => checkUi([]))).toBe('bad_ui_value');
    });

    it('clamps and steps numbers', () => {
        const ui = checkUi({ overrides: { stage: { scrim: 93, spriteScale: 12, spriteBaseline: -40 }, type: { size: 40, lineHeight: 1.62 }, surface: { tintStrength: -3 } } });
        const values = resolveUi(ui);
        expect(values.stage).toMatchObject({ scrim: 70, spriteScale: 80, spriteBaseline: -8 });
        expect(values.type).toMatchObject({ size: 22, lineHeight: 1.6 });
        expect(values.surface.tintStrength).toBe(0);
    });

    it('never lets the reroll counter hide', () => {
        expect(UI_FIELDS.widgets.rerollCounter.values).toEqual(['pinned', 'sheet']);
        const error = (() => {
            try {
                checkUi({ overrides: { widgets: { rerollCounter: 'hidden' } } });
            } catch (caught) {
                return caught;
            }
            return null;
        })();
        expect(error.code).toBe('bad_ui_value');
        expect(error.message).toMatch(/never hidden/);
    });

    it('gives the odds readout no off, spoken line pill/bar/hidden, and free actions pill or bar (never hidden)', () => {
        expect(UI_FIELDS.plaques.odds.values).toEqual(['exact-and-band', 'band-only', 'dice-formula']);
        expect(codeOf(() => checkUi({ overrides: { plaques: { odds: 'off' } } }))).toBe('bad_ui_value');
        expect(UI_FIELDS.plaques.speech.values).toEqual(['pill', 'bar', 'hidden']);
        expect(UI_FIELDS.plaques.freeAction.values).toEqual(['pill', 'bar']);
        const error = (() => {
            try {
                checkUi({ overrides: { plaques: { freeAction: 'hidden' } } });
            } catch (caught) {
                return caught;
            }
            return null;
        })();
        expect(error.code).toBe('bad_ui_value');
        expect(error.message).toMatch(/never hidden/);
    });

    it('has no key for the hard locks', () => {
        const keys = UI_GROUPS.flatMap(group => Object.keys(UI_FIELDS[group]).map(key => `${group}.${key}`.toLowerCase()));
        for (const word of ['tier', 'ruling', 'forfeit', 'doom', 'textbox', 'input', 'prompt']) {
            expect(keys.filter(key => key.includes(word))).toEqual([]);
        }
        expect(Object.keys(UI_FIELDS.widgets)).not.toContain('tierBadge');
    });

    it('keeps only real changes and resets per group', () => {
        const ui = checkUi({ preset: 'cinema-dock', overrides: { stage: { height: 'tall', scrim: 40 }, plaques: { odds: 'band-only' } } });
        expect(ui.overrides).toEqual({ stage: { scrim: 40 }, plaques: { odds: 'band-only' } });
        expect(isCustomised(ui)).toBe(true);
        expect(resetGroup(ui, 'stage').overrides).toEqual({ plaques: { odds: 'band-only' } });
        expect(isCustomised(resetGroup(ui))).toBe(false);
        expect(codeOf(() => resetGroup(ui, 'tier'))).toBe('bad_ui_value');
        expect(safeUi({ preset: 'nope' })).toEqual(defaultUi());
    });

    it('checks look names and imported files with the same closed check', () => {
        expect(checkProfileName('  Quiet   reading ')).toBe('Quiet reading');
        expect(codeOf(() => checkProfileName(''))).toBe('bad_ui_profile');
        expect(codeOf(() => checkProfileName('x'.repeat(41)))).toBe('bad_ui_profile');
        const file = { schema: 'bk.ui-profile/1', name: 'Quiet', ui: { preset: 'chronicle-book', profileId: 'abcdefghijklmnopqrst' }, exportedAt: '2026-12-10T00:00:00.000Z' };
        expect(checkUiProfileFile(file)).toEqual({
            name: 'Quiet',
            ui: {
                schema: 'bk.ui/1',
                preset: 'casebook-column',
                desktopPreset: 'casebook-column',
                phonePreset: 'casebook-column',
                profileId: null,
                overrides: {},
                phoneOverrides: {},
            },
        });
        expect(codeOf(() => checkUiProfileFile({ ...file, more: true }))).toBe('bad_ui_profile');
        expect(codeOf(() => checkUiProfileFile({ ...file, ui: { overrides: { widgets: { rerollCounter: 'hidden' } } } }))).toBe('bad_ui_profile');
        expect(codeOf(() => checkUiProfileFile({ ...file, ui: { overrides: { plaques: { speech: 'textbox' } } } }))).toBe('bad_ui_profile');
        expect(codeOf(() => checkUiProfileFile({ ...file, schema: 'bk.ui/1' }))).toBe('bad_ui_profile');
    });

    it('defaults the dice theatre to the grand roll and reads the old animated die as it', () => {
        expect(resolveUi(defaultUi()).plaques.diceTheatre).toBe('grand-roll');
        expect(UI_FIELDS.plaques.diceTheatre.values).toEqual(['grand-roll', 'quick-die', 'crisp-stamp', 'instant']);
        const old = resolveUi({ preset: 'full-bleed', overrides: { plaques: { diceTheatre: 'animated-die' } } });
        expect(old.plaques.diceTheatre).toBe('grand-roll');
        const quick = resolveUi({ preset: 'full-bleed', overrides: { plaques: { diceTheatre: 'quick-die' } } });
        expect(quick.plaques.diceTheatre).toBe('quick-die');
        expect(applyPerfCaps(old, { reducedMotion: true }).values.plaques.diceTheatre).toBe('crisp-stamp');
        expect(applyPerfCaps(quick, { perf: 'lite' }).values.plaques.diceTheatre).toBe('crisp-stamp');
        expect(applyPerfCaps(old, { perf: 'full' }).values.plaques.diceTheatre).toBe('grand-roll');
    });

    it('caps craft for device performance when drawing, never the saved look', () => {
        const values = resolveUi({ preset: 'full-bleed', overrides: { surface: { grain: true } } });
        const lite = applyPerfCaps(values, { perf: 'lite' });
        expect(lite.values.plaques.diceTheatre).toBe('crisp-stamp');
        expect(lite.values.surface).toMatchObject({ shadow: 'flat', grain: false });
        expect(lite.values.stage.vignette).toBe(false);
        expect(lite.capped['surface.shadow']).toBe(PERF_NOTE.lite);
        expect(lite.values.plaques.odds).toBe(values.plaques.odds);
        expect(lite.values.stage.height).toBe(values.stage.height);
        expect(values.surface.shadow).toBe('deep');
        expect(applyPerfCaps(values, { perf: 'balanced' }).values.surface.shadow).toBe('soft');
        expect(applyPerfCaps(values, { perf: 'full' }).capped).toEqual({});
    });

    it('keeps the battle look to a closed list with nothing that hides a hard lock', () => {
        expect(UI_GROUPS).toContain('battle');
        expect(Object.fromEntries(Object.entries(UI_FIELDS.battle).map(([key, rule]) => [key, rule.values]))).toEqual({
            layout: ['folio', 'compact'],
            partyStrip: ['pinned', 'sheet'],
            report: ['full', 'short'],
            harm: ['exact', 'bars'],
            deck: ['grouped', 'list'],
            enemies: ['sprites', 'medallions'],
        });
        expect(codeOf(() => checkUi({ overrides: { battle: { intents: 'hidden' } } }))).toBe('unknown_field');
        expect(codeOf(() => checkUi({ overrides: { battle: { harm: 'hidden' } } }))).toBe('bad_ui_value');
        expect(resolveUi(defaultUi()).battle).toEqual({ layout: 'folio', partyStrip: 'pinned', report: 'full', harm: 'exact', deck: 'grouped', enemies: 'sprites' });
        expect(resolveUi({ preset: 'tactical-minimal' }).battle).toMatchObject({ layout: 'compact', enemies: 'medallions' });
        const values = resolveUi(defaultUi());
        expect(applyPerfCaps(values, { perf: 'lite' }).values.battle).toMatchObject({ enemies: 'medallions', report: 'short' });
        const phone = applyPerfCaps(values, { perf: 'full', phone: true });
        expect(phone.values.battle.enemies).toBe('medallions');
        expect(phone.capped['battle.enemies']).toMatch(/medallions/);
        expect(phone.values.battle.layout).toBe('compact');
        expect(phone.capped['battle.layout']).toMatch(/compact/);
        expect(values.battle.enemies).toBe('sprites');
    });

    it('names odds bands', () => {
        expect([95, 80, 64, 50, 40, 25, 19, 0].map(oddsBand)).toEqual(['Very likely', 'Very likely', 'Likely', 'Even odds', 'Even odds', 'Unlikely', 'Long shot', 'Long shot']);
    });

    it('defaults reading flow to book pages and defaults phone layout to Phantom Stage', () => {
        expect(PRESET_LABELS['phantom-stage']).toBe('Phantom Stage');
        expect(PRESET_LABELS['cinema-dock']).toBe('Cinema Dock');
        expect(defaultUi().phonePreset).toBe('phantom-stage');
        expect(defaultUi().desktopPreset).toBe('storybook-folio');
        expect(UI_FIELDS.type.flow.values).toEqual(['pages', 'scroll']);
        expect(resolveUi(defaultUi()).type.flow).toBe('pages');
        expect(resolveUi(checkUi({ overrides: { type: { flow: 'scroll' } } })).type.flow).toBe('scroll');
    });
});
