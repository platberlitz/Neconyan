// Contrast maths for --neco-accent-gradient, the fill behind the dark label of the Home and
// assistant Open buttons. Dependency-free so unit tests and the server can load it.

// The label needs 4.5:1, so a stop that already reaches it keeps the colour the user picked.
export const ACCENT_GRADIENT_MIN_CONTRAST = 4.5;
// A washed stop is lifted past that, with a margin for the rounding between this sum and the browser's paint.
export const ACCENT_GRADIENT_LIFT_TARGET = 4.6;

// Share of the accent colour in the gradient's second and third stops; the rest is --neco-cream.
export const ACCENT_GRADIENT_PRIMARY_SHARE = 0.4;
export const ACCENT_GRADIENT_SECONDARY_SHARE = 0.72;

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
