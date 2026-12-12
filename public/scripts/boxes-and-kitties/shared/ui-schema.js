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

// The Table Studio look (section 8.16). A closed list of fixed words, clamped
// numbers and true or false: no field holds free text, CSS, HTML or a web
// address, and no key reaches a rule, a tier, a reroll count or the tier
// badge, the ruling card or the forfeit wording.

export const UI_SCHEMA = 'bk.ui/1';
export const UI_PROFILE_SCHEMA = 'bk.ui-profile/1';
export const UI_PROFILE_LIMIT = 12;
export const UI_PROFILE_NAME_MAX = 40;
export const UI_PROFILE_IMPORT_MAX_BYTES = 16 * 1024;
export const UI_PRESETS = Object.freeze(['storybook-folio', 'visual-novel', 'full-bleed', 'chronicle-book', 'tactical-minimal']);
export const UI_GROUPS = Object.freeze(['stage', 'type', 'plaques', 'widgets', 'surface', 'battle']);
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
    }),
    battle: Object.freeze({
        layout: choice('folio', 'compact'),
        partyStrip: choice('pinned', 'sheet'),
        report: choice('full', 'short'),
        harm: choice('exact', 'bars'),
        deck: choice('grouped', 'list'),
        enemies: choice('sprites', 'medallions'),
    }),
});

const FOLIO = Object.freeze({
    stage: { height: 'standard', fit: 'smart-centre', scrim: 35, vignette: true, spriteScale: 100, spriteBias: 'centre', spriteBaseline: 0, portraitFrame: 'crest', ornaments: 'full' },
    type: { font: 'follow', size: 'follow', lineHeight: 1.65, measure: 'comfortable', voiceStyling: 'standard', flow: 'pages' },
    plaques: { layout: 'stacked', stakes: 'always', seal: 'struck', odds: 'exact-and-band', diceTheatre: 'animated-die', speech: 'pill' },
    widgets: { vitals: 'pinned', secondWinds: 'sheet', clocks: 'pinned', people: 'sheet', persona: 'pinned', sceneTags: 'hidden', rerollCounter: 'pinned', statuses: 'pinned' },
    surface: { tint: 'off', tintStrength: 0, density: 'comfortable', corners: 'soft', shadow: 'soft', genreAtmosphere: false, grain: false },
    battle: { layout: 'folio', partyStrip: 'pinned', report: 'full', harm: 'exact', deck: 'grouped', enemies: 'sprites' },
});

const PRESET_CHANGES = Object.freeze({
    'storybook-folio': {},
    'visual-novel': {
        stage: { height: 'tall', scrim: 20, portraitFrame: 'cameo' },
        type: { voiceStyling: 'theatrical' },
        plaques: { layout: 'compact' },
    },
    'full-bleed': {
        stage: { fit: 'cover', scrim: 60, vignette: true },
        surface: { shadow: 'deep' },
    },
    'chronicle-book': {
        stage: { height: 'short', ornaments: 'light' },
        type: { font: 'storybook-serif', measure: 'wide', voiceStyling: 'subtle' },
        plaques: { seal: 'flat' },
        widgets: { clocks: 'sheet', persona: 'sheet' },
    },
    'tactical-minimal': {
        stage: { height: 'short', vignette: false, ornaments: 'off', portraitFrame: 'tile' },
        type: { font: 'crisp-sans', measure: 'wide' },
        plaques: { layout: 'compact', seal: 'flat', diceTheatre: 'instant' },
        surface: { density: 'dense', corners: 'crisp', shadow: 'flat' },
        battle: { layout: 'compact', enemies: 'medallions' },
    },
});

export const PRESET_LABELS = Object.freeze({
    'storybook-folio': 'Storybook Folio',
    'visual-novel': 'Cinematic Stage',
    'full-bleed': 'Atmospheric Full-Bleed',
    'chronicle-book': 'Chronicle Book',
    'tactical-minimal': 'Tactical Minimal',
});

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

function checkOverrides(value) {
    if (!isPlainObject(value)) throw badValue('overrides');
    const out = {};
    for (const [group, entry] of Object.entries(value)) {
        if (!UI_GROUPS.includes(group)) throw unknown(`overrides.${group}`);
        const checked = checkGroup(group, entry, `overrides.${group}`);
        if (Object.keys(checked).length) out[group] = checked;
    }
    return out;
}

export function presetValues(preset = 'storybook-folio') {
    const changes = PRESET_CHANGES[preset] ?? PRESET_CHANGES['storybook-folio'];
    const out = {};
    for (const group of UI_GROUPS) out[group] = { ...FOLIO[group], ...changes[group] };
    return out;
}

export function defaultUi() {
    return { schema: UI_SCHEMA, preset: 'storybook-folio', profileId: null, overrides: {} };
}

// Checks a `ui` block. Unknown keys and out-of-list values are refused;
// numbers are clamped. Overrides equal to the preset are dropped so the
// block keeps only real changes.
export function checkUi(value) {
    if (!isPlainObject(value)) throw badValue('ui', 'The look must be an object.');
    for (const key of Object.keys(value)) {
        if (!['schema', 'preset', 'profileId', 'overrides'].includes(key)) throw unknown(key);
    }
    if (value.schema !== undefined && value.schema !== UI_SCHEMA) throw badValue('schema');
    const preset = value.preset ?? 'storybook-folio';
    if (!UI_PRESETS.includes(preset)) throw badValue('preset');
    const profileId = value.profileId ?? null;
    if (profileId !== null && (typeof profileId !== 'string' || !PROFILE_ID.test(profileId))) throw badValue('profileId');
    const overrides = value.overrides === undefined ? {} : checkOverrides(value.overrides);
    return { schema: UI_SCHEMA, preset, profileId, overrides: overridesFor(preset, mergeValues(presetValues(preset), overrides)) };
}

function mergeValues(base, overrides) {
    const out = {};
    for (const group of UI_GROUPS) out[group] = { ...base[group], ...overrides[group] };
    return out;
}

// The full look to draw: preset defaults, then the player's changes.
export function resolveUi(ui) {
    const checked = safeUi(ui);
    return mergeValues(presetValues(checked.preset), checked.overrides);
}

// Only the values that differ from the preset.
export function overridesFor(preset, values) {
    const base = presetValues(preset);
    const out = {};
    for (const group of UI_GROUPS) {
        for (const [key, value] of Object.entries(values?.[group] ?? {})) {
            if (base[group][key] !== value) (out[group] ??= {})[key] = value;
        }
    }
    return out;
}

export function isCustomised(ui) {
    return Object.keys(safeUi(ui).overrides).length > 0;
}

export function resetGroup(ui, group = null) {
    const checked = safeUi(ui);
    if (group !== null && !UI_GROUPS.includes(group)) throw badValue('group');
    const overrides = { ...checked.overrides };
    if (group === null) return { ...checked, overrides: {} };
    delete overrides[group];
    return { ...checked, overrides };
}

// Never throws: a stored or device copy that fails the check falls back to the
// default look.
export function safeUi(value) {
    try {
        return checkUi(value ?? defaultUi());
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
        return { name: checkProfileName(value.name), ui: { ...ui, profileId: null } };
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
    if (reducedMotion) cap('plaques', 'diceTheatre', capAt(DICE_ORDER, drawn.plaques.diceTheatre, 'crisp-stamp'), 'Limited by reduced motion');
    if (perf === 'lite') {
        cap('plaques', 'diceTheatre', capAt(DICE_ORDER, drawn.plaques.diceTheatre, 'crisp-stamp'), PERF_NOTE.lite);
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
