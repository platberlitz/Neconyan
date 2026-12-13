/**
 * Pure dialogue colour palette, assignment, conflict separation, and WCAG
 * contrast engine for Boxes & Kitties. Reproduces Neconyan's Dialogue Colors
 * extension palettes and colour maths without touching host RP settings.
 *
 * Pure module: no DOM, deterministic (no random calls), runs identically in Node and browser.
 */

export const DIALOGUE_MODES = Object.freeze(['off', 'names', 'speech', 'both']);
export const DIALOGUE_THEME_MODES = Object.freeze(['auto', 'light', 'dark']);
export const DIALOGUE_MIN_CONTRAST = 4.5;
export const DIALOGUE_HIGHLIGHT_ALPHA = 0x26 / 255;
export const DIALOGUE_MIN_DELTA_E = 3.5;
export const DIALOGUE_HUE_THRESHOLD = 12;
export const DIALOGUE_LIGHTNESS_THRESHOLD = 8;
export const DIALOGUE_MAX_CHANGES = 64;
export const DIALOGUE_CUSTOM_LIMIT = 8;

export const MECHA_KRIS_SPEAKER_KEY = 'gm:mecha-kris';
export const MECHA_KRIS_DEFAULT_COLOUR = '#4ade80';
export const DEFAULT_NARRATOR_COLOUR = '#888888';

export const DIALOGUE_PALETTES = Object.freeze({
    pastel: Object.freeze([[340, 70, 75], [200, 70, 75], [120, 50, 70], [45, 80, 70], [280, 60, 75], [170, 60, 70], [20, 80, 75], [240, 60, 75]]),
    neon: Object.freeze([[320, 100, 60], [180, 100, 50], [90, 100, 50], [45, 100, 55], [270, 100, 60], [150, 100, 45], [0, 100, 60], [210, 100, 55]]),
    earth: Object.freeze([[25, 50, 55], [45, 40, 50], [90, 30, 45], [150, 35, 45], [180, 30, 50], [30, 60, 60], [60, 35, 55], [120, 25, 50]]),
    jewel: Object.freeze([[340, 70, 45], [200, 80, 40], [150, 70, 40], [45, 80, 50], [280, 70, 45], [170, 70, 40], [0, 75, 50], [220, 75, 45]]),
    muted: Object.freeze([[350, 30, 60], [200, 30, 55], [120, 25, 55], [45, 35, 60], [280, 25, 55], [170, 30, 55], [20, 35, 60], [240, 25, 55]]),
    jade: Object.freeze([[170, 60, 55], [150, 55, 50], [160, 65, 45], [165, 50, 60], [155, 70, 40], [140, 45, 55], [175, 55, 50], [130, 60, 45]]),
    forest: Object.freeze([[120, 50, 50], [90, 45, 45], [100, 55, 40], [110, 40, 55], [80, 50, 35], [130, 45, 50], [95, 60, 45], [85, 55, 40]]),
    ocean: Object.freeze([[200, 70, 60], [190, 65, 55], [180, 60, 65], [210, 55, 60], [170, 75, 50], [220, 50, 65], [195, 80, 45], [205, 60, 70]]),
    sunset: Object.freeze([[15, 85, 60], [35, 90, 55], [25, 80, 65], [40, 75, 70], [30, 95, 50], [20, 70, 75], [45, 85, 55], [10, 80, 60]]),
    aurora: Object.freeze([[280, 50, 70], [300, 55, 65], [260, 45, 75], [290, 60, 60], [270, 65, 55], [310, 40, 80], [285, 70, 50], [275, 55, 70]]),
    warm: Object.freeze([[20, 70, 65], [35, 75, 60], [45, 65, 70], [30, 80, 55], [40, 85, 50], [25, 90, 60], [50, 60, 75], [15, 75, 65]]),
    cool: Object.freeze([[210, 60, 70], [240, 55, 65], [200, 65, 75], [225, 70, 60], [190, 75, 55], [250, 50, 80], [215, 80, 50], [235, 60, 75]]),
    berry: Object.freeze([[330, 70, 60], [350, 65, 55], [320, 60, 70], [340, 75, 50], [360, 80, 45], [310, 55, 75], [345, 85, 40], [325, 70, 65]]),
    monochrome: Object.freeze([[0, 0, 30], [0, 0, 40], [0, 0, 50], [0, 0, 60], [0, 0, 70], [0, 0, 80], [0, 0, 90], [0, 0, 20]]),
    protanopia: Object.freeze([[45, 80, 60], [200, 80, 55], [270, 60, 65], [30, 90, 55], [180, 70, 50], [300, 50, 60], [60, 70, 55], [220, 70, 60]]),
    deuteranopia: Object.freeze([[45, 80, 60], [220, 80, 55], [280, 60, 65], [30, 90, 55], [200, 70, 50], [320, 50, 60], [60, 70, 55], [240, 70, 60]]),
    tritanopia: Object.freeze([[0, 70, 60], [180, 70, 55], [330, 60, 65], [20, 80, 55], [200, 60, 50], [350, 50, 60], [160, 70, 55], [10, 70, 60]]),
});

export const DIALOGUE_THEME_NAMES = Object.freeze([...Object.keys(DIALOGUE_PALETTES), 'custom']);

const SPEAKER_KEY_RE = /^(?:pc|narrator|(?:gm|npc|party):[a-z0-9][a-z0-9._-]{0,63})$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;

export function normalizeHexColour(value, fallback = null) {
    if (typeof value !== 'string') return fallback;
    const trimmed = value.trim();
    const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
    return HEX_RE.test(withHash) ? withHash.toLowerCase() : fallback;
}

export function isValidSpeakerKey(key) {
    return typeof key === 'string' && SPEAKER_KEY_RE.test(key);
}

export function slugSpeakerId(raw) {
    const cleaned = String(raw || '')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return cleaned && /^[a-z0-9]/.test(cleaned) ? cleaned : '';
}

export function speakerKeyFor(target, view = null) {
    if (!target || typeof target !== 'object') return null;
    if (target.key && isValidSpeakerKey(target.key)) return target.key;
    const gmPackId = slugSpeakerId(view?.gm?.id || view?.gm?.packId || target.gmId || 'beau') || 'beau';
    if (target.kind === 'narrate' || target.role === 'narrator') return 'narrator';
    if (target.role === 'player' || target.id === 'pc') return 'pc';
    const rawId = slugSpeakerId(target.id || target.speakerId || target.name);
    if (target.role === 'gm' || rawId === 'gm' || rawId === 'gm-avatar' || rawId === 'npc-gm-avatar') {
        return `gm:${gmPackId}`;
    }
    if (target.role === 'party') {
        if (rawId === gmPackId || rawId === 'gm-avatar' || rawId === 'npc-gm-avatar') return `gm:${gmPackId}`;
        if (target.originNpcId) {
            const orig = slugSpeakerId(target.originNpcId);
            if (orig) return `npc:${orig}`;
        }
        return rawId ? `party:${rawId}` : null;
    }
    if (target.role === 'npc') {
        return rawId ? `npc:${rawId}` : null;
    }
    return null;
}

export function hexToRgb(hex) {
    const clean = normalizeHexColour(hex, '#888888');
    return [
        parseInt(clean.slice(1, 3), 16),
        parseInt(clean.slice(3, 5), 16),
        parseInt(clean.slice(5, 7), 16),
    ];
}

export function rgbToHex(r, g, b) {
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function hslToHex(h, s, l) {
    const hue = ((h % 360) + 360) % 360;
    const sat = Math.max(0, Math.min(100, s)) / 100;
    const lig = Math.max(0, Math.min(100, l)) / 100;
    const a = sat * Math.min(lig, 1 - lig);
    const channel = (n) => {
        const k = (n + hue / 30) % 12;
        const colour = lig - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
        return Math.round(255 * colour).toString(16).padStart(2, '0');
    };
    return `#${channel(0)}${channel(8)}${channel(4)}`;
}

export function hexToHsl(hex) {
    const [r0, g0, b0] = hexToRgb(hex);
    const r = r0 / 255;
    const g = g0 / 255;
    const b = b0 / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        h = max === r
            ? ((g - b) / d + (g < b ? 6 : 0)) * 60
            : max === g
                ? ((b - r) / d + 2) * 60
                : ((r - g) / d + 4) * 60;
    }
    return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

function srgbToLinear(c) {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex) {
    const [r, g, b] = hexToRgb(hex);
    return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrastRatio(hexA, hexB) {
    const la = relativeLuminance(hexA);
    const lb = relativeLuminance(hexB);
    const hi = Math.max(la, lb);
    const lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
}

export function compositeAlphaHex(fgHex, alpha, bgHex) {
    const [fr, fg, fb] = hexToRgb(fgHex);
    const [br, bg, bb] = hexToRgb(bgHex);
    const a = Math.max(0, Math.min(1, alpha));
    return rgbToHex(
        fr * a + br * (1 - a),
        fg * a + bg * (1 - a),
        fb * a + bb * (1 - a),
    );
}

export function hexToOklab(hex) {
    const [r0, g0, b0] = hexToRgb(hex);
    const r = srgbToLinear(r0);
    const g = srgbToLinear(g0);
    const b = srgbToLinear(b0);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
}

export function oklabDistance(hexA, hexB) {
    const [l1, a1, b1] = hexToOklab(hexA);
    const [l2, a2, b2] = hexToOklab(hexB);
    return Math.hypot(l1 - l2, a1 - a2, b1 - b2) * 100;
}

export function coloursConflict(hexA, hexB) {
    const a = normalizeHexColour(hexA);
    const b = normalizeHexColour(hexB);
    if (!a || !b) return false;
    if (a === b) return true;
    if (oklabDistance(a, b) < DIALOGUE_MIN_DELTA_E) return true;
    const [h1, , l1] = hexToHsl(a);
    const [h2, , l2] = hexToHsl(b);
    const hDiff = Math.min(Math.abs(h1 - h2), 360 - Math.abs(h1 - h2));
    return hDiff < DIALOGUE_HUE_THRESHOLD && Math.abs(l1 - l2) < DIALOGUE_LIGHTNESS_THRESHOLD;
}

export function shiftPaletteTripleForTheme([h, s, l], isDark) {
    return [h, s, isDark ? Math.min(l + 15, 85) : Math.max(l - 15, 35)];
}

export function applyBrightnessShift(hex, brightness = 0, isDark = true) {
    const clean = normalizeHexColour(hex, '#888888');
    const b = Math.max(-100, Math.min(100, Math.round(Number(brightness) || 0)));
    if (b === 0) return clean;
    const [h, s, l] = hexToHsl(clean);
    const minL = isDark ? 45 : 12;
    const maxL = isDark ? 92 : 65;
    const targetL = b > 0
        ? l + ((maxL - l) * (b / 100) * 0.85)
        : l - ((l - minL) * (Math.abs(b) / 100) * 0.85);
    const nextL = Math.max(minL, Math.min(maxL, Math.round(targetL)));
    const satDelta = b > 0 ? Math.round((b / 100) * -10) : Math.round((Math.abs(b) / 100) * 8);
    const nextS = s === 0 ? 0 : Math.max(10, Math.min(100, s + satDelta));
    return hslToHex(h, nextS, nextL);
}

export function enforceContrast(hex, surfaceHex, minRatio = DIALOGUE_MIN_CONTRAST) {
    const base = normalizeHexColour(hex, '#888888');
    const surface = normalizeHexColour(surfaceHex, '#1c1917');
    const initialRatio = contrastRatio(base, surface);
    if (initialRatio >= minRatio) {
        return { colour: base, adjusted: false, ratio: Number(initialRatio.toFixed(2)) };
    }
    const [h, s, l] = hexToHsl(base);
    const goLight = contrastRatio('#ffffff', surface) >= contrastRatio('#000000', surface);
    const step = goLight ? 1 : -1;
    let currentL = l;
    let best = base;
    let bestRatio = initialRatio;
    for (let i = 0; i < 100; i += 1) {
        currentL += step;
        if (currentL < 0 || currentL > 100) break;
        const candidate = hslToHex(h, s, currentL);
        const ratio = contrastRatio(candidate, surface);
        if (ratio > bestRatio) {
            best = candidate;
            bestRatio = ratio;
        }
        if (ratio >= minRatio) {
            return { colour: candidate, adjusted: true, ratio: Number(ratio.toFixed(2)) };
        }
    }
    const fallback = goLight ? '#f5f5f5' : '#111111';
    const fallbackRatio = contrastRatio(fallback, surface);
    if (fallbackRatio > bestRatio) {
        return { colour: fallback, adjusted: true, ratio: Number(fallbackRatio.toFixed(2)) };
    }
    return { colour: best, adjusted: best !== base, ratio: Number(bestRatio.toFixed(2)) };
}

export function parseCssSurfaceToHex(value, fallbackDark = true) {
    if (typeof value === 'string') {
        const direct = normalizeHexColour(value);
        if (direct) return direct;
        const m = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
        if (m) return rgbToHex(Number(m[1]), Number(m[2]), Number(m[3]));
    }
    return fallbackDark ? '#1e1b18' : '#f7f3ec';
}

export function isSurfaceDark(surfaceHex) {
    return relativeLuminance(normalizeHexColour(surfaceHex, '#1e1b18')) < 0.35;
}

export function paletteHexesFor(theme = 'pastel', { isDark = true, custom = [] } = {}) {
    if (theme === 'custom') {
        const cleaned = (Array.isArray(custom) ? custom : [])
            .map((c) => normalizeHexColour(c))
            .filter(Boolean)
            .slice(0, DIALOGUE_CUSTOM_LIMIT);
        if (cleaned.length) return cleaned;
    }
    const triples = DIALOGUE_PALETTES[theme] || DIALOGUE_PALETTES.pastel;
    return triples.map((triple) => {
        const [h, s, l] = shiftPaletteTripleForTheme(triple, isDark);
        return hslToHex(h, s, l);
    });
}

function stableHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function separateCandidate(seedHex, usedHexes, key) {
    const conflictsWithAny = (hex) => usedHexes.some((other) => coloursConflict(hex, other));
    if (!conflictsWithAny(seedHex)) return seedHex;
    const [h, s, l] = hexToHsl(seedHex);
    const rotations = [30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180];
    for (const rot of rotations) {
        const candidate = hslToHex(h + rot, s, l);
        if (!conflictsWithAny(candidate)) return candidate;
    }
    for (const deltaL of [12, -12, 22, -22, 30, -30]) {
        const candidate = hslToHex(h, s, Math.max(15, Math.min(88, l + deltaL)));
        if (!conflictsWithAny(candidate)) return candidate;
    }
    if (s === 0) {
        for (let gl = 20; gl <= 85; gl += 5) {
            const candidate = hslToHex(0, 0, gl);
            if (!conflictsWithAny(candidate)) return candidate;
        }
    }
    // Deterministic best-separated fallback without randomness.
    const offset = (stableHash(key) % 12) * 30;
    let best = seedHex;
    let bestMinDist = -1;
    for (let step = 0; step < 12; step += 1) {
        const candidate = hslToHex(h + offset + step * 30, Math.max(s, 45), l);
        const minDist = usedHexes.reduce((acc, other) => Math.min(acc, oklabDistance(candidate, other)), 1000);
        if (minDist > bestMinDist) {
            bestMinDist = minDist;
            best = candidate;
        }
    }
    return best;
}

export function normalizeDialogueConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const mode = DIALOGUE_MODES.includes(src.mode) ? src.mode : 'off';
    const theme = DIALOGUE_THEME_NAMES.includes(src.theme) ? src.theme : 'pastel';
    const brightness = Math.max(-100, Math.min(100, Math.round(Number(src.brightness) || 0)));
    const themeMode = DIALOGUE_THEME_MODES.includes(src.themeMode) ? src.themeMode : 'auto';
    const highlight = Boolean(src.highlight);
    const narratorEnabled = typeof src.narrator === 'boolean'
        ? src.narrator
        : Boolean(src.narrator?.enabled);
    const narratorColour = normalizeHexColour(
        src.narratorColour ?? src.narrator?.baseColour,
        DEFAULT_NARRATOR_COLOUR,
    );
    const custom = Array.isArray(src.custom)
        ? src.custom.map((c) => normalizeHexColour(c)).filter(Boolean).slice(0, DIALOGUE_CUSTOM_LIMIT)
        : [];
    return {
        mode,
        theme,
        brightness,
        themeMode,
        highlight,
        narrator: { enabled: narratorEnabled, baseColour: narratorColour },
        custom,
    };
}

export function checkColourChangeList(changes) {
    if (!Array.isArray(changes)) return { ok: false, code: 'bad_colour_changes', detail: 'Changes must be an array.' };
    if (changes.length > DIALOGUE_MAX_CHANGES) {
        return { ok: false, code: 'bad_colour_changes', detail: `At most ${DIALOGUE_MAX_CHANGES} colour changes per save.` };
    }
    const clean = [];
    for (const item of changes) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { ok: false, code: 'bad_colour_changes', detail: 'Each colour change must be an object.' };
        }
        if (!isValidSpeakerKey(item.key)) {
            return { ok: false, code: 'bad_colour_key', detail: `Unknown speaker key: ${String(item.key || '')}` };
        }
        if (item.baseColour === null) {
            clean.push({ key: item.key, reset: true });
            continue;
        }
        const entry = { key: item.key };
        if (item.baseColour !== undefined) {
            const hex = normalizeHexColour(item.baseColour);
            if (!hex) return { ok: false, code: 'bad_colour_value', detail: `Invalid colour for ${item.key}.` };
            entry.baseColour = hex;
        }
        if (item.keep !== undefined) entry.keep = Boolean(item.keep);
        if (item.locked !== undefined) entry.locked = Boolean(item.locked);
        if (item.name !== undefined && typeof item.name === 'string') {
            entry.name = item.name.trim().slice(0, 80);
        }
        clean.push(entry);
    }
    return { ok: true, changes: clean };
}

/**
 * Resolve effective contrast-checked colours for a list of speakers.
 * Never mutates stored assignments or repeatedly re-adjusts prior effective
 * outputs, so toggling light/dark themes produces zero colour drift.
 */
export function resolveSpeakerColours(speakersOrOptions, maybeOptions = {}) {
    const isSingleObject = speakersOrOptions && !Array.isArray(speakersOrOptions) && typeof speakersOrOptions === 'object';
    const rawSpeakers = isSingleObject ? (speakersOrOptions.speakers ?? []) : (speakersOrOptions ?? []);
    const opts = isSingleObject ? speakersOrOptions : (maybeOptions || {});

    const mergedRawConfig = opts.config
        ? opts.config
        : {
            ...(opts.dialogue || {}),
            ...(opts.dialoguePalette?.custom ? { custom: opts.dialoguePalette.custom } : {}),
            narrator: {
                enabled: Boolean(opts.dialogue?.narrator),
                baseColour: opts.dialoguePalette?.narratorColour ?? DEFAULT_NARRATOR_COLOUR,
            },
        };
    const assignments = opts.assignments ?? opts.storedEntries ?? {};
    const surfaceHex = opts.surfaceHex ?? '#1e1b18';
    const explicitDark = typeof opts.isDark === 'boolean'
        ? opts.isDark
        : (typeof opts.isDarkSurface === 'boolean' ? opts.isDarkSurface : null);

    const config = normalizeDialogueConfig(mergedRawConfig);
    const surface = parseCssSurfaceToHex(surfaceHex, explicitDark !== false);
    const isDark = config.themeMode === 'dark'
        ? true
        : config.themeMode === 'light'
            ? false
            : (typeof explicitDark === 'boolean' ? explicitDark : isSurfaceDark(surface));

    const palette = paletteHexesFor(config.theme, { isDark, custom: config.custom });
    const usedBases = [];
    const usedEffective = [];

    const hasNarrator = rawSpeakers.some((sp) => (typeof sp === 'string' ? sp : sp?.key) === 'narrator');
    const speakers = hasNarrator
        ? rawSpeakers
        : [{ key: 'narrator', name: 'Narrator', role: 'narrator' }, ...rawSpeakers];

    const narratorBase = normalizeHexColour(
        assignments?.narrator?.baseColour ?? config.narrator.baseColour,
        DEFAULT_NARRATOR_COLOUR,
    );
    if (config.narrator.enabled) {
        usedBases.push(narratorBase);
    }

    // Reserve locked/kept manual colours first so automatic slots never collide with them.
    for (const sp of speakers) {
        const key = typeof sp === 'string' ? sp : sp?.key;
        if (!isValidSpeakerKey(key)) continue;
        const saved = assignments?.[key];
        const manual = normalizeHexColour(saved?.baseColour);
        if (manual && (saved?.locked || saved?.keep)) {
            usedBases.push(manual);
        }
    }

    const result = new Map();
    let paletteCursor = 0;

    for (const rawSpeaker of speakers) {
        const speaker = typeof rawSpeaker === 'string'
            ? { key: rawSpeaker, name: rawSpeaker, role: 'npc' }
            : rawSpeaker;
        const key = speaker?.key;
        if (!isValidSpeakerKey(key) || result.has(key)) continue;

        const saved = assignments?.[key] || null;
        const savedManual = normalizeHexColour(saved?.baseColour);
        const locked = Boolean(saved?.locked);
        const keep = Boolean(saved?.keep);
        let baseColour = null;
        let source = 'palette';

        if (key === 'narrator') {
            baseColour = savedManual || config.narrator.baseColour || DEFAULT_NARRATOR_COLOUR;
            source = savedManual ? 'manual' : 'narrator-default';
        } else if (savedManual) {
            baseColour = savedManual;
            source = 'manual';
        } else if (key === MECHA_KRIS_SPEAKER_KEY) {
            baseColour = MECHA_KRIS_DEFAULT_COLOUR;
            source = 'gm-default';
        } else {
            let chosen = null;
            for (let i = 0; i < palette.length; i += 1) {
                const candidate = palette[(paletteCursor + i) % palette.length];
                const candidateEffective = applyBrightnessShift(candidate, config.brightness, isDark);
                if (!usedBases.some((u) => coloursConflict(candidate, u))
                    && !usedEffective.some((u) => coloursConflict(candidateEffective, u))) {
                    chosen = candidate;
                    paletteCursor = (paletteCursor + i + 1) % palette.length;
                    break;
                }
            }
            if (!chosen) {
                const fallbackSeed = palette[paletteCursor % palette.length];
                paletteCursor = (paletteCursor + 1) % palette.length;
                chosen = separateCandidate(fallbackSeed, usedBases, key);
            }
            baseColour = chosen;
        }

        const brightened = (source === 'manual' && locked)
            ? baseColour
            : applyBrightnessShift(baseColour, config.brightness, isDark);

        const contrasted = enforceContrast(brightened, surface, DIALOGUE_MIN_CONTRAST);
        let effectiveColour = contrasted.colour;
        let adjusted = contrasted.adjusted || brightened !== baseColour;
        let ratio = contrasted.ratio;
        const [er, eg, eb] = hexToRgb(effectiveColour);
        let highlightBg = `rgba(${er}, ${eg}, ${eb}, ${DIALOGUE_HIGHLIGHT_ALPHA.toFixed(3)})`;

        if (config.highlight) {
            const composited = compositeAlphaHex(effectiveColour, DIALOGUE_HIGHLIGHT_ALPHA, surface);
            const hlCheck = enforceContrast(effectiveColour, composited, DIALOGUE_MIN_CONTRAST);
            if (hlCheck.ratio >= DIALOGUE_MIN_CONTRAST) {
                effectiveColour = hlCheck.colour;
                adjusted = adjusted || hlCheck.adjusted;
                ratio = hlCheck.ratio;
                const [r, g, b] = hexToRgb(effectiveColour);
                highlightBg = `rgba(${r}, ${g}, ${b}, ${DIALOGUE_HIGHLIGHT_ALPHA.toFixed(3)})`;
            }
        }

        usedBases.push(baseColour);
        usedEffective.push(effectiveColour);

        result.set(key, {
            key,
            name: speaker.name || saved?.name || key,
            role: speaker.role || (key === 'pc' ? 'player' : key === 'narrator' ? 'narrator' : key.startsWith('gm:') ? 'gm' : key.startsWith('party:') ? 'party' : 'npc'),
            baseColour,
            colour: effectiveColour,
            effectiveColour,
            adjusted,
            contrast: ratio,
            contrastRatio: ratio,
            highlightBg,
            locked,
            keep,
            source,
            count: Number.isFinite(speaker.count) ? speaker.count : 0,
        });
    }

    const speakersObject = Object.fromEntries(result.entries());
    return {
        config,
        surface,
        surfaceHex: surface,
        isDark,
        isDarkSurface: isDark,
        entries: result,
        speakers: speakersObject,
        narrator: result.get('narrator'),
    };
}
