// Contrast maths for --neco-accent-gradient, the fill behind the dark label of the Home and
// assistant Open buttons. Dependency-free so unit tests and the server can load it.

// The label needs 4.5:1, so a stop that already reaches it keeps the colour the user picked.
export const ACCENT_GRADIENT_MIN_CONTRAST = 4.5;
// A washed stop is lifted past that, with a margin for the rounding between this sum and the browser's paint.
export const ACCENT_GRADIENT_LIFT_TARGET = 4.6;

// Share of the accent colour in the gradient's second and third stops; the rest is --neco-cream.
export const ACCENT_GRADIENT_PRIMARY_SHARE = 0.4;
export const ACCENT_GRADIENT_SECONDARY_SHARE = 0.72;

export const ACCENT_TEXT_MIN_CONTRAST = 4.5;
export const ACCENT_TEXT_TARGET_CONTRAST = 4.6;

let accentTextCanvas = null;

export function mixColorChannels(first, second, amount) {
    return first.slice(0, 3).map((channel, index) => Math.round(channel + ((second[index] - channel) * amount)));
}

export function getRelativeLuminanceFromChannels(channels) {
    const luminance = (value) => {
        const normalized = channels[value] / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    return (0.2126 * luminance(0)) + (0.7152 * luminance(1)) + (0.0722 * luminance(2));
}

export function getContrastRatioFromChannels(first, second) {
    const lighter = Math.max(getRelativeLuminanceFromChannels(first), getRelativeLuminanceFromChannels(second));
    const darker = Math.min(getRelativeLuminanceFromChannels(first), getRelativeLuminanceFromChannels(second));
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Washes an accent colour with cream just enough for the gradient stop mixed at `share` to keep a
 * dark `label` readable. The colour the user picked is returned to null when it already passes.
 * @param {number[]} channels RGB channels of the accent colour
 * @param {number[]} creamChannels RGB channels of --neco-cream
 * @param {number[]} labelChannels RGB channels of the label painted on the gradient
 * @param {number} share Accent share of the gradient stop
 * @returns {number[] | null} RGB channels of the washed colour, or null when no wash is needed
 */
export function getAccentPastelChannels(channels, creamChannels, labelChannels, share) {
    if (![channels, creamChannels, labelChannels].every(candidate => Array.isArray(candidate) && candidate.length >= 3)) {
        return null;
    }
    const labelLuminance = getRelativeLuminanceFromChannels(labelChannels);
    // A stop is `share` accent and the rest cream, as color-mix(in srgb, accent share%, cream).
    const stopWith = (accentChannels) => mixColorChannels(creamChannels, accentChannels, share);
    const passes = (stop, minimum) => getContrastRatioFromChannels(stop, labelChannels) >= minimum;
    if (passes(stopWith(channels), ACCENT_GRADIENT_MIN_CONTRAST)) {
        return null;
    }
    for (let step = 1; step <= 100; step++) {
        const pastel = mixColorChannels(channels, creamChannels, step / 100);
        if (passes(stopWith(pastel), ACCENT_GRADIENT_LIFT_TARGET)) {
            return pastel;
        }
    }
    // Cream itself does not satisfy this label, so washing cannot help.
    return labelLuminance < getRelativeLuminanceFromChannels(creamChannels) ? creamChannels.slice(0, 3) : null;
}

/**
 * Adjusts an accent colour toward black or white only when its contrast against any
 * active surface falls below minimumContrast, preserving already-passing accents.
 * @param {number[]|null} accentChannels Accent RGB channels
 * @param {Array<number[]|null>} surfaceChannelsList Surface RGB channels to check against
 * @param {number} [minimumContrast] Minimum passing contrast ratio
 * @param {number} [targetContrast] Target contrast ratio when adjusting
 * @returns {number[]|null} Adjusted RGB channels, or null when already passing
 */
export function getAccentTextChannels(
    accentChannels,
    surfaceChannelsList,
    minimumContrast = ACCENT_TEXT_MIN_CONTRAST,
    targetContrast = ACCENT_TEXT_TARGET_CONTRAST,
) {
    if (!Array.isArray(accentChannels) || accentChannels.length < 3 || !Array.isArray(surfaceChannelsList)) {
        return null;
    }
    const validSurfaces = surfaceChannelsList.filter(surface => Array.isArray(surface) && surface.length >= 3);
    if (validSurfaces.length === 0) {
        return null;
    }

    const minContrastFor = candidate => Math.min(
        ...validSurfaces.map(surface => getContrastRatioFromChannels(candidate, surface)),
    );

    if (minContrastFor(accentChannels) >= minimumContrast) {
        return null;
    }

    const darkTarget = [0, 0, 0];
    const lightTarget = [255, 255, 255];
    const darkContrast = minContrastFor(darkTarget);
    const lightContrast = minContrastFor(lightTarget);
    const mixTarget = darkContrast >= lightContrast ? darkTarget : lightTarget;
    const effectiveTarget = Math.min(targetContrast, Math.max(darkContrast, lightContrast));

    let low = 0;
    let high = 1;
    let best = mixTarget;
    for (let step = 0; step < 12; step++) {
        const mid = (low + high) / 2;
        const candidate = mixColorChannels(accentChannels, mixTarget, mid);
        if (minContrastFor(candidate) >= effectiveTarget) {
            best = candidate;
            high = mid;
        } else {
            low = mid;
        }
    }
    return best;
}

export function readPaintedColorOver(value, backdropChannels = null) {
    if (typeof value !== 'string' || !value.trim()) {
        return null;
    }
    const trimmed = value.trim();
    const rgb = trimmed.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d+(?:\.\d+)?)\s*)?\)$/i);
    if (rgb) {
        const channels = [Math.round(Number(rgb[1])), Math.round(Number(rgb[2])), Math.round(Number(rgb[3]))];
        const alpha = rgb[4] === undefined ? 1 : Math.min(1, Math.max(0, Number(rgb[4])));
        if (alpha >= 1) {
            return channels;
        }
        if (alpha <= 0) {
            return backdropChannels;
        }
        return backdropChannels ? mixColorChannels(backdropChannels, channels, alpha) : null;
    }
    if (typeof document === 'undefined') {
        return null;
    }
    accentTextCanvas ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
    const context = accentTextCanvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
        return null;
    }
    context.fillStyle = '#010203';
    context.fillStyle = trimmed;
    if (context.fillStyle === '#010203') {
        return null;
    }
    context.clearRect(0, 0, 1, 1);
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue, alphaByte] = context.getImageData(0, 0, 1, 1).data;
    if (alphaByte === 255) {
        return [red, green, blue];
    }
    if (alphaByte === 0) {
        return backdropChannels;
    }
    return backdropChannels ? mixColorChannels(backdropChannels, [red, green, blue], alphaByte / 255) : null;
}

/**
 * Syncs --neco-accent-text on :root from the active surface and accent tokens.
 * Only sets an override when the active accent falls below 4.5:1 against the active
 * chat/code surfaces; already-passing accents unset the override.
 * @param {CSSStyleDeclaration|null} [computedBodyStyle] Optional pre-read getComputedStyle(document.body)
 */
export function syncAccentTextToken(computedBodyStyle = null) {
    if (typeof document === 'undefined' || !document.body || !document.documentElement) {
        return;
    }
    const bodyStyle = computedBodyStyle ?? getComputedStyle(document.body);
    const rootDataset = document.documentElement.dataset;
    const surfaceFallback = rootDataset.sbSurfaceTone === 'light' ? [255, 255, 255] : [0, 0, 0];
    const canvasChannels = readPaintedColorOver(bodyStyle.getPropertyValue('--neco-canvas'), surfaceFallback);
    const blurTintChannels = readPaintedColorOver(bodyStyle.getPropertyValue('--SmartThemeBlurTintColor'), canvasChannels);
    const surfaceChannels = readPaintedColorOver(bodyStyle.getPropertyValue('--neco-surface'), canvasChannels);
    const userChannels = readPaintedColorOver(bodyStyle.getPropertyValue('--neco-user'), surfaceChannels);
    const accentChannels = readPaintedColorOver(bodyStyle.getPropertyValue('--neco-ginger'), surfaceChannels);

    const rootStyle = document.documentElement.style;
    if (!accentChannels || !surfaceChannels) {
        if (rootStyle.getPropertyValue('--neco-accent-text')) {
            rootStyle.removeProperty('--neco-accent-text');
        }
        return;
    }

    const surfaces = [surfaceChannels];
    const surfaceIsLight = getRelativeLuminanceFromChannels(surfaceChannels) > 0.179;
    if (userChannels && (getRelativeLuminanceFromChannels(userChannels) > 0.179) === surfaceIsLight) {
        surfaces.push(userChannels);
    }
    if (blurTintChannels) {
        const codeOnSurface = mixColorChannels(surfaceChannels, blurTintChannels, 0.7);
        if ((getRelativeLuminanceFromChannels(codeOnSurface) > 0.179) === surfaceIsLight) {
            surfaces.push(codeOnSurface);
        }
        if (userChannels) {
            const codeOnUser = mixColorChannels(userChannels, blurTintChannels, 0.7);
            if ((getRelativeLuminanceFromChannels(codeOnUser) > 0.179) === surfaceIsLight) {
                surfaces.push(codeOnUser);
            }
        }
    }

    const textChannels = getAccentTextChannels(accentChannels, surfaces);
    const nextValue = textChannels ? `rgb(${textChannels.join(', ')})` : '';
    if (nextValue) {
        if (rootStyle.getPropertyValue('--neco-accent-text') !== nextValue) {
            rootStyle.setProperty('--neco-accent-text', nextValue);
        }
    } else if (rootStyle.getPropertyValue('--neco-accent-text')) {
        rootStyle.removeProperty('--neco-accent-text');
    }
}
