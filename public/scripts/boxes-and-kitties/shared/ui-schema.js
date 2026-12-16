export {
    PERF_LABELS,
    PERF_LEVELS,
    PERF_MODES,
    PERF_STORAGE_KEY,
    UI_DEVICE_STORAGE_KEY,
    VIEWS,
    autoPerf,
    craftFor,
    imagePreloadStrategy,
    isView,
    normalisePerf,
    normalisePerfChoice,
} from './craft.js';
export { oddsBandLabel as oddsBand } from './labels.js';

// Closed Table Studio schema: fixed enums, clamped numbers and booleans only.

import { checkLookStyle, normalizeLookStyle } from './look-css.js';
import { AUTO_COMIC_MODES, BUBBLE_THEMES } from './bubble-tone.js';
import {
    DEFAULT_NARRATOR_COLOUR,
    DIALOGUE_CUSTOM_LIMIT,
    DIALOGUE_MODES,
    DIALOGUE_THEME_MODES,
    DIALOGUE_THEME_NAMES,
    normalizeHexColour,
} from './dialogue-colours.js';

export const UI_SCHEMA = 'bk.ui/1';
export const UI_PROFILE_SCHEMA = 'bk.ui-profile/1';
export const UI_PROFILE_LIMIT = 12;
export const UI_PROFILE_NAME_MAX = 40;
export const UI_PROFILE_IMPORT_MAX_BYTES = 16 * 1024;
export const DEFAULT_DESKTOP_PRESET = 'storybook-folio';
export const DEFAULT_PHONE_PRESET = 'phantom-stage';
export const UI_PRESETS = Object.freeze([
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
export const LEGACY_PRESET_MAP = Object.freeze({
    'cinematic-stage': 'cinema-dock',
    'visual-novel': 'cinema-dock',
    'chronicle-book': 'casebook-column',
    'full-bleed-table': 'standing-stage',
    'full-bleed': 'standing-stage',
});
export const UI_GROUPS = Object.freeze(['stage', 'type', 'plaques', 'widgets', 'surface', 'battle', 'bubble', 'dialogue']);
const PROFILE_ID = /^[a-z2-7]{20}$/;

const choice = (...values) => Object.freeze({ kind: 'choice', values: Object.freeze(values) });
const range = (min, max, step = 1, words = []) => Object.freeze({ kind: 'number', min, max, step, words: Object.freeze(words) });
const flag = Object.freeze({ kind: 'boolean' });
const placement = choice('pinned', 'sheet', 'hidden');

export const UI_FIELDS = Object.freeze({
    stage: Object.freeze({
        height: choice('short', 'standard', 'tall'),
        fit: choice('smart-centre', 'cover', 'contain'),
        scrim: range(0, 70, 5),
        vignette: flag,
        spriteScale: range(80, 120),
        spriteBias: choice('left', 'centre', 'right'),
        spriteBaseline: range(-8, 8),
        portraitFrame: choice('crest', 'cameo', 'round', 'tile'),
        ornaments: choice('full', 'light', 'off'),
        persona: choice('auto', 'always', 'off'),
        props: choice('show', 'plain'),
    }),
    type: Object.freeze({
        font: choice('follow', 'storybook-serif', 'crisp-sans'),
        size: range(14, 22, 1, ['follow']),
        lineHeight: range(1.4, 1.9, 0.05),
        measure: choice('narrow', 'comfortable', 'wide'),
        voiceStyling: choice('subtle', 'standard', 'theatrical'),
        flow: choice('pages', 'scroll'),
    }),
    plaques: Object.freeze({
        layout: choice('stacked', 'compact', 'two-column'),
        stakes: choice('always', 'tap'),
        seal: choice('struck', 'flat'),
        odds: choice('exact-and-band', 'band-only', 'dice-formula'),
        diceTheatre: choice('animated-die', 'crisp-stamp', 'instant'),
        speech: choice('pill', 'bar', 'hidden'),
        freeAction: choice('pill', 'bar'),
    }),
    widgets: Object.freeze({
        vitals: placement,
        secondWinds: placement,
        clocks: placement,
        people: placement,
        persona: placement,
        sceneTags: placement,
        rerollCounter: choice('pinned', 'sheet'),
        statuses: placement,
    }),
    surface: Object.freeze({
        tint: choice('off', 'accent', 'secondary'),
        tintStrength: range(0, 12),
        density: choice('comfortable', 'cosy', 'dense'),
        corners: choice('soft', 'crisp', 'shell'),
        shadow: choice('flat', 'soft', 'deep'),
        genreAtmosphere: flag,
        grain: flag,
        motion: choice('follow', 'off'),
    }),
    battle: Object.freeze({
        layout: choice('folio', 'compact'),
        partyStrip: choice('pinned', 'sheet'),
        report: choice('full', 'short'),
        harm: choice('exact', 'bars'),
        deck: choice('grouped', 'list'),
        enemies: choice('sprites', 'medallions'),
    }),
    bubble: Object.freeze({
        theme: choice(...BUBBLE_THEMES),
        autoComic: choice(...AUTO_COMIC_MODES),
    }),
    dialogue: Object.freeze({
        mode: choice(...DIALOGUE_MODES),
        theme: choice(...DIALOGUE_THEME_NAMES),
        brightness: range(-100, 100, 5),
        themeMode: choice(...DIALOGUE_THEME_MODES),
        highlight: flag,
        narrator: flag,
    }),
});

const FOLIO = Object.freeze({
    stage: { height: 'standard', fit: 'smart-centre', scrim: 35, vignette: true, spriteScale: 100, spriteBias: 'centre', spriteBaseline: 0, portraitFrame: 'crest', ornaments: 'full', persona: 'auto', props: 'show' },
    type: { font: 'follow', size: 'follow', lineHeight: 1.65, measure: 'comfortable', voiceStyling: 'standard', flow: 'pages' },
    plaques: { layout: 'stacked', stakes: 'always', seal: 'struck', odds: 'exact-and-band', diceTheatre: 'animated-die', speech: 'pill', freeAction: 'pill' },
    widgets: { vitals: 'pinned', secondWinds: 'sheet', clocks: 'pinned', people: 'sheet', persona: 'pinned', sceneTags: 'hidden', rerollCounter: 'pinned', statuses: 'pinned' },
    surface: { tint: 'off', tintStrength: 0, density: 'comfortable', corners: 'soft', shadow: 'soft', genreAtmosphere: false, grain: false, motion: 'follow' },
    battle: { layout: 'folio', partyStrip: 'pinned', report: 'full', harm: 'exact', deck: 'grouped', enemies: 'sprites' },
    bubble: { theme: 'storybook', autoComic: 'auto' },
    dialogue: { mode: 'off', theme: 'pastel', brightness: 0, themeMode: 'auto', highlight: false, narrator: false },
});

const PRESET_CHANGES = Object.freeze({
    'phantom-stage': {
        stage: { height: 'tall', fit: 'cover', scrim: 40, vignette: true, spriteScale: 105, spriteBias: 'left', spriteBaseline: 0, portraitFrame: 'tile', ornaments: 'full' },
        type: { font: 'crisp-sans', voiceStyling: 'theatrical', flow: 'pages' },
        plaques: { layout: 'compact', seal: 'struck', stakes: 'always' },
        surface: { corners: 'crisp', shadow: 'deep' },
    },
    'cinema-dock': {
        stage: { height: 'tall', fit: 'cover', scrim: 25, vignette: true, spriteScale: 100, spriteBias: 'centre', portraitFrame: 'cameo', ornaments: 'light' },
        type: { font: 'crisp-sans', voiceStyling: 'theatrical', flow: 'pages' },
        plaques: { layout: 'compact' },
        surface: { shadow: 'deep' },
    },
    'standing-stage': {
        stage: { height: 'tall', fit: 'cover', scrim: 55, vignette: true, spriteScale: 110, spriteBias: 'centre', portraitFrame: 'cameo', ornaments: 'light' },
        type: { voiceStyling: 'theatrical', flow: 'pages' },
        plaques: { layout: 'compact' },
        surface: { shadow: 'deep' },
    },
    'casebook-column': {
        stage: { height: 'tall', fit: 'cover', scrim: 30, vignette: true, spriteScale: 95, spriteBias: 'left', portraitFrame: 'tile', ornaments: 'light' },
        type: { font: 'storybook-serif', measure: 'narrow', voiceStyling: 'standard', flow: 'pages' },
        plaques: { layout: 'stacked', seal: 'flat' },
        widgets: { clocks: 'sheet', persona: 'sheet' },
        surface: { corners: 'crisp', shadow: 'soft' },
    },
    'pantheon-plaque': {
        stage: { height: 'tall', fit: 'cover', scrim: 45, vignette: true, spriteScale: 115, spriteBias: 'left', portraitFrame: 'crest', ornaments: 'full' },
        type: { font: 'storybook-serif', voiceStyling: 'theatrical', flow: 'pages' },
        plaques: { layout: 'stacked', seal: 'struck' },
        surface: { corners: 'crisp', shadow: 'deep' },
    },
    'classic-adv': {
        stage: { height: 'tall', fit: 'cover', scrim: 30, vignette: true, spriteScale: 105, spriteBias: 'centre', portraitFrame: 'cameo', ornaments: 'light' },
        type: { font: 'follow', voiceStyling: 'standard', flow: 'pages' },
        plaques: { layout: 'compact' },
        surface: { corners: 'soft', shadow: 'soft' },
    },
    'nvl-overlay': {
        stage: { height: 'tall', fit: 'cover', scrim: 65, vignette: true, spriteScale: 95, spriteBias: 'centre', portraitFrame: 'round', ornaments: 'light' },
        type: { font: 'storybook-serif', measure: 'comfortable', voiceStyling: 'standard', flow: 'pages' },
        plaques: { layout: 'stacked', seal: 'flat' },
        surface: { shadow: 'deep' },
    },
    'storybook-folio': {},
    'tactical-minimal': {
        stage: { height: 'short', vignette: false, ornaments: 'off', portraitFrame: 'tile' },
        type: { font: 'crisp-sans', measure: 'wide' },
        plaques: { layout: 'compact', seal: 'flat', diceTheatre: 'instant' },
        surface: { density: 'dense', corners: 'crisp', shadow: 'flat' },
        battle: { layout: 'compact', enemies: 'medallions' },
    },
});

export const PRESET_LABELS = Object.freeze({
    'phantom-stage': 'Phantom Stage',
    'cinema-dock': 'Cinema Dock',
    'standing-stage': 'Standing Stage',
    'casebook-column': 'Casebook Column',
    'pantheon-plaque': 'Pantheon Plaque',
    'classic-adv': 'Classic VN',
    'nvl-overlay': 'NVL Overlay',
    'storybook-folio': 'Storybook Folio',
    'tactical-minimal': 'Tactical Minimal',
});

export const PRESET_SUMMARIES = Object.freeze({
    'phantom-stage': 'Big corner bust, slanted black box, tilted nameplate',
    'cinema-dock': 'Letterboxed scene band over a framed portrait dock',
    'standing-stage': 'Row of waist-up sprites, text straight on the scene',
    'casebook-column': 'Portrait rail, dark column, roll and choices inline',
    'pantheon-plaque': 'Tall side figure beside a parchment plaque',
    'classic-adv': 'Centred bust above a rounded speech box',
    'nvl-overlay': 'Full-page story overlay beside the speaker',
    'storybook-folio': 'Framed illustration over a printed page',
    'tactical-minimal': 'Dense HUD, choices always on screen',
});

export const PRESET_STYLES = Object.freeze({
    'phantom-stage': 'Bold slanted comic',
    'cinema-dock': 'Letterbox film',
    'standing-stage': 'Theatre line-up',
    'casebook-column': 'Dark detective notebook',
    'pantheon-plaque': 'Ornate myth plaque',
    'classic-adv': 'Classic visual novel',
    'nvl-overlay': 'Full-page novel',
    'storybook-folio': 'Storybook',
    'tactical-minimal': 'Tactics HUD',
});

export const PRESET_CAST = Object.freeze({
    'phantom-stage': { desktop: 'solo', phone: 'solo' },
    'cinema-dock': { desktop: 'duo', phone: 'duo' },
    'standing-stage': { desktop: 'duo', phone: 'duo' },
    'casebook-column': { desktop: 'rail', phone: 'rail' },
    'pantheon-plaque': { desktop: 'solo', phone: 'solo' },
    'classic-adv': { desktop: 'duo', phone: 'solo' },
    'nvl-overlay': { desktop: 'solo', phone: 'solo' },
    'storybook-folio': { desktop: 'duo', phone: 'duo' },
    'tactical-minimal': { desktop: 'solo', phone: 'solo' },
});

export const CAST_LABELS = Object.freeze({ solo: 'Solo', duo: 'Duo', rail: 'Solo + rail' });

export function normalizePreset(value) {
    if (typeof value !== 'string') return null;
    const mapped = LEGACY_PRESET_MAP[value] ?? value;
    return UI_PRESETS.includes(mapped) ? mapped : null;
}

export class UiSchemaError extends Error {
    constructor(code, message, path = '') {
        super(message);
        this.name = 'UiSchemaError';
        this.status = 400;
        this.code = code;
        this.path = path;
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unknown(path) {
    return new UiSchemaError('unknown_field', `'${path}' is not a Table Studio setting.`, path);
}

function badValue(path, message = `'${path}' is not a value Table Studio allows.`) {
    return new UiSchemaError('bad_ui_value', message, path);
}

function checkValue(rule, value, path) {
    if (rule.kind === 'boolean') {
        if (typeof value !== 'boolean') throw badValue(path);
        return value;
    }
    if (rule.kind === 'choice') {
        if (!rule.values.includes(value)) {
            if (path === 'widgets.rerollCounter' && value === 'hidden') {
                throw badValue(path, 'The reroll counter can be pinned or kept in the sheet, never hidden.');
            }
            if (path === 'plaques.freeAction' && value === 'hidden') {
                throw badValue(path, 'Own actions can be a pill or a bar, never hidden.');
            }
            throw badValue(path);
        }
        return value;
    }
    if (typeof value === 'string' && rule.words.includes(value)) return value;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw badValue(path);
    const clamped = Math.min(rule.max, Math.max(rule.min, value));
    const stepped = rule.min + Math.round((clamped - rule.min) / rule.step) * rule.step;
    return Math.round(Math.min(rule.max, stepped) * 100) / 100;
}

function checkGroup(group, value, path) {
    if (!isPlainObject(value)) throw badValue(path);
    const fields = UI_FIELDS[group];
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!Object.hasOwn(fields, key)) throw unknown(`${path}.${key}`);
        out[key] = checkValue(fields[key], entry, `${group}.${key}`);
    }
    return out;
}

function checkOverrides(value, fieldName = 'overrides') {
    if (!isPlainObject(value)) throw badValue(fieldName);
    const out = {};
    for (const [group, entry] of Object.entries(value)) {
        if (!UI_GROUPS.includes(group)) throw unknown(`${fieldName}.${group}`);
        const checked = checkGroup(group, entry, `${fieldName}.${group}`);
        if (Object.keys(checked).length) out[group] = checked;
    }
    return out;
}

export function presetValues(preset = DEFAULT_DESKTOP_PRESET) {
    const normalized = normalizePreset(preset) ?? DEFAULT_DESKTOP_PRESET;
    const changes = PRESET_CHANGES[normalized] ?? PRESET_CHANGES[DEFAULT_DESKTOP_PRESET];
    const out = {};
    for (const group of UI_GROUPS) out[group] = { ...FOLIO[group], ...changes[group] };
    return out;
}

export function defaultUi() {
    return {
        schema: UI_SCHEMA,
        preset: DEFAULT_DESKTOP_PRESET,
        desktopPreset: DEFAULT_DESKTOP_PRESET,
        phonePreset: DEFAULT_PHONE_PRESET,
        profileId: null,
        overrides: {},
        phoneOverrides: {},
    };
}

function diffValues(base, values) {
    const out = {};
    for (const group of UI_GROUPS) {
        for (const [key, value] of Object.entries(values?.[group] ?? {})) {
            if (base[group][key] !== value) (out[group] ??= {})[key] = value;
        }
    }
    return out;
}

// Checks a `ui` block. Unknown keys and out-of-list values are refused;
// numbers are clamped. Legacy preset IDs map seamlessly to the current 9-preset
// catalogue. Overrides equal to the active baseline are dropped so the block
// keeps only real changes.
function checkDialoguePalette(raw) {
    if (raw === undefined || raw === null) return null;
    if (!isPlainObject(raw)) throw badValue('dialoguePalette', 'Dialogue palette must be an object.');
    const allowedKeys = ['narratorColour', 'custom'];
    for (const k of Object.keys(raw)) {
        if (!allowedKeys.includes(k)) throw unknown(`dialoguePalette.${k}`);
    }
    const narratorColour = raw.narratorColour === undefined
        ? DEFAULT_NARRATOR_COLOUR
        : normalizeHexColour(raw.narratorColour);
    if (!narratorColour) throw badValue('dialoguePalette.narratorColour');
    let custom = [];
    if (raw.custom !== undefined) {
        if (!Array.isArray(raw.custom) || raw.custom.length > DIALOGUE_CUSTOM_LIMIT) {
            throw badValue('dialoguePalette.custom');
        }
        custom = raw.custom.map((item, idx) => {
            const hex = normalizeHexColour(item);
            if (!hex) throw badValue(`dialoguePalette.custom.${idx}`);
            return hex;
        });
    }
    if (narratorColour === DEFAULT_NARRATOR_COLOUR && custom.length === 0) return null;
    return { narratorColour, custom };
}

export function checkUi(value) {
    if (!isPlainObject(value)) throw badValue('ui', 'The look must be an object.');
    const allowed = ['schema', 'preset', 'desktopPreset', 'phonePreset', 'profileId', 'overrides', 'phoneOverrides', 'style', 'dialoguePalette'];
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) throw unknown(key);
    }
    if (value.schema !== undefined && value.schema !== UI_SCHEMA) throw badValue('schema');
    const hasExplicitDesktop = value.desktopPreset !== undefined;
    const hasExplicitPhone = value.phonePreset !== undefined;
    const hasLegacyPreset = value.preset !== undefined;
    const rawDesktop = hasExplicitDesktop ? value.desktopPreset : (hasLegacyPreset ? value.preset : DEFAULT_DESKTOP_PRESET);
    const desktopPreset = normalizePreset(rawDesktop);
    if (!desktopPreset) throw badValue(hasExplicitDesktop ? 'desktopPreset' : 'preset');
    let phonePreset;
    if (hasExplicitPhone) {
        phonePreset = normalizePreset(value.phonePreset);
        if (!phonePreset) throw badValue('phonePreset');
    } else if (!hasExplicitDesktop && hasLegacyPreset && desktopPreset !== DEFAULT_DESKTOP_PRESET) {
        phonePreset = desktopPreset;
    } else {
        phonePreset = DEFAULT_PHONE_PRESET;
    }
    const profileId = value.profileId ?? null;
    if (profileId !== null && (typeof profileId !== 'string' || !PROFILE_ID.test(profileId))) throw badValue('profileId');
    const rawOverrides = value.overrides === undefined ? {} : checkOverrides(value.overrides, 'overrides');
    const rawPhoneOverrides = value.phoneOverrides === undefined ? {} : checkOverrides(value.phoneOverrides, 'phoneOverrides');
    const overrides = overridesFor(desktopPreset, mergeValues(presetValues(desktopPreset), rawOverrides));
    const phoneBaseline = mergeValues(presetValues(phonePreset), overrides);
    const phoneOverrides = diffValues(phoneBaseline, mergeValues(phoneBaseline, rawPhoneOverrides));
    const styleCheck = checkLookStyle(value.style);
    if (!styleCheck.ok) throw badValue('style', styleCheck.detail);
    const dialoguePalette = checkDialoguePalette(value.dialoguePalette);
    const out = {
        schema: UI_SCHEMA,
        preset: desktopPreset,
        desktopPreset,
        phonePreset,
        profileId,
        overrides,
        phoneOverrides,
    };
    if (styleCheck.value.enabled || styleCheck.value.css.length > 0) {
        out.style = styleCheck.value;
    }
    if (dialoguePalette) {
        out.dialoguePalette = dialoguePalette;
    }
    return out;
}

export function stripLookStyle(ui) {
    const checked = safeUi(ui);
    if (!checked.style) return checked;
    const rest = { ...checked };
    delete rest.style;
    return rest;
}

export function lookStyleOf(ui) {
    return normalizeLookStyle(ui?.style);
}

export function normalizeUiProfile(value) {
    return checkUi(value ?? defaultUi());
}

function mergeValues(base, overrides) {
    const out = {};
    for (const group of UI_GROUPS) out[group] = { ...base[group], ...overrides[group] };
    return out;
}

export function presetForDevice(ui, device = 'desktop') {
    const checked = safeUi(ui);
    return device === 'phone' ? checked.phonePreset : checked.desktopPreset;
}

// The full look to draw: preset defaults for the active device, then overrides.
export function resolveUi(ui, { device = 'desktop' } = {}) {
    const checked = safeUi(ui);
    const preset = device === 'phone' ? checked.phonePreset : checked.desktopPreset;
    const merged = mergeValues(presetValues(preset), checked.overrides);
    return device === 'phone' ? mergeValues(merged, checked.phoneOverrides) : merged;
}

// Only the values that differ from the preset.
export function overridesFor(preset, values) {
    return diffValues(presetValues(preset), values);
}

export function isCustomised(ui, device = null) {
    const checked = safeUi(ui);
    if (device === 'desktop') return Object.keys(checked.overrides).length > 0;
    if (device === 'phone') return Object.keys(checked.phoneOverrides).length > 0 || Object.keys(checked.overrides).length > 0;
    return Object.keys(checked.overrides).length > 0 || Object.keys(checked.phoneOverrides).length > 0;
}

export function resetGroup(ui, group = null, device = null) {
    const checked = safeUi(ui);
    if (group !== null && !UI_GROUPS.includes(group)) throw badValue('group');
    const overrides = { ...checked.overrides };
    const phoneOverrides = { ...checked.phoneOverrides };
    if (group === null) {
        if (device === 'phone') return { ...checked, phoneOverrides: {} };
        if (device === 'desktop') return { ...checked, overrides: {} };
        return { ...checked, overrides: {}, phoneOverrides: {} };
    }
    if (device !== 'phone') delete overrides[group];
    if (device !== 'desktop') delete phoneOverrides[group];
    return { ...checked, overrides, phoneOverrides };
}

// Never throws: a stored or device copy that fails the check falls back to the
// default look.
export function safeUi(value) {
    try {
        return normalizeUiProfile(value);
    } catch {
        return defaultUi();
    }
}

export function checkProfileName(value) {
    if (typeof value !== 'string') throw new UiSchemaError('bad_ui_profile', 'A saved look needs a name.', 'name');
    const name = value.replace(/\s+/g, ' ').trim();
    if (!name || name.length > UI_PROFILE_NAME_MAX || /[<>{}`]/.test(name)) {
        throw new UiSchemaError('bad_ui_profile', `A look name is 1 to ${UI_PROFILE_NAME_MAX} characters, without brackets.`, 'name');
    }
    return name;
}

// An exported look file. The same closed check as the `ui` block.
export function checkUiProfileFile(value) {
    try {
        if (!isPlainObject(value)) throw unknown('file');
        for (const key of Object.keys(value)) {
            if (!['schema', 'name', 'ui', 'exportedAt'].includes(key)) throw unknown(key);
        }
        if (value.schema !== UI_PROFILE_SCHEMA) throw badValue('schema');
        if (value.exportedAt !== undefined && (typeof value.exportedAt !== 'string' || value.exportedAt.length > 40)) throw badValue('exportedAt');
        const ui = checkUi(value.ui);
        const importedUi = { ...ui, profileId: null };
        if (importedUi.style) {
            importedUi.style = { enabled: false, css: importedUi.style.css };
            if (!importedUi.style.css) delete importedUi.style;
        }
        return { name: checkProfileName(value.name), ui: importedUi };
    } catch (error) {
        if (error instanceof UiSchemaError) {
            throw new UiSchemaError('bad_ui_profile', `That file is not a Table Studio look: ${error.message}`, error.path);
        }
        throw error;
    }
}

// Device performance caps (section 8.16.9). Applied when drawing, never saved.
const DICE_ORDER = ['instant', 'crisp-stamp', 'animated-die'];
const ORNAMENT_ORDER = ['off', 'light', 'full'];
const SHADOW_ORDER = ['flat', 'soft', 'deep'];

function capAt(order, value, max) {
    return order.indexOf(value) > order.indexOf(max) ? max : value;
}

export const PERF_NOTE = Object.freeze({ lite: 'Limited by Device performance: Lite', balanced: 'Limited by Device performance: Balanced' });
const PHONE_NOTE = 'Phones always show foes as medallions';
const PHONE_LAYOUT_NOTE = 'Phones use the compact battle layout so more moves fit on screen';

export function applyPerfCaps(values, { perf = 'balanced', reducedMotion = false, phone = false } = {}) {
    const drawn = mergeValues(values, {});
    const capped = {};
    const cap = (group, key, next, note) => {
        if (drawn[group][key] !== next) {
            drawn[group][key] = next;
            capped[`${group}.${key}`] = note;
        }
    };
    if (reducedMotion) {
        cap('plaques', 'diceTheatre', capAt(DICE_ORDER, drawn.plaques.diceTheatre, 'crisp-stamp'), 'Limited by reduced motion');
        cap('surface', 'motion', 'off', 'Limited by reduced motion');
    }
    if (perf === 'lite') {
        cap('plaques', 'diceTheatre', capAt(DICE_ORDER, drawn.plaques.diceTheatre, 'crisp-stamp'), PERF_NOTE.lite);
        cap('surface', 'motion', 'off', PERF_NOTE.lite);
        cap('stage', 'ornaments', capAt(ORNAMENT_ORDER, drawn.stage.ornaments, 'light'), PERF_NOTE.lite);
        cap('surface', 'shadow', 'flat', PERF_NOTE.lite);
        cap('surface', 'grain', false, PERF_NOTE.lite);
        cap('stage', 'vignette', false, PERF_NOTE.lite);
        cap('battle', 'enemies', 'medallions', PERF_NOTE.lite);
        cap('battle', 'report', 'short', PERF_NOTE.lite);
    } else if (perf === 'balanced') {
        cap('surface', 'shadow', capAt(SHADOW_ORDER, drawn.surface.shadow, 'soft'), PERF_NOTE.balanced);
        if (phone) cap('surface', 'grain', false, PERF_NOTE.balanced);
    }
    if (phone) {
        cap('battle', 'enemies', 'medallions', PHONE_NOTE);
        cap('battle', 'layout', 'compact', PHONE_LAYOUT_NOTE);
    }
    return { values: drawn, capped };
}
