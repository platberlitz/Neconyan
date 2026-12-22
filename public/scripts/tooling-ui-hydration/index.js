export const TOOLING_UI_HYDRATION_STATUS = Object.freeze({
    READY: 'ready',
    LOAD: 'load',
    REUSE_PENDING: 'reuse-pending',
});

function normalizeNumber(value) {
    const numberValue = Number(value);
    return Number.isFinite(numberValue) ? numberValue : null;
}

/**
 * Resolves lazy library hydration state without touching the DOM.
 * @param {object} options Options.
 * @param {boolean} [options.isLoaded=false] Whether library is already available.
 * @param {boolean} [options.hasPendingLoad=false] Whether a load promise already exists.
 * @returns {{status: string, shouldLoad: boolean, shouldReusePendingLoad: boolean}}
 */
export function resolveLazyToolingLibraryHydration({
    isLoaded = false,
    hasPendingLoad = false,
} = {}) {
    if (isLoaded) {
        return {
            status: TOOLING_UI_HYDRATION_STATUS.READY,
            shouldLoad: false,
            shouldReusePendingLoad: false,
        };
    }

    if (hasPendingLoad) {
        return {
            status: TOOLING_UI_HYDRATION_STATUS.REUSE_PENDING,
            shouldLoad: false,
            shouldReusePendingLoad: true,
        };
    }

    return {
        status: TOOLING_UI_HYDRATION_STATUS.LOAD,
        shouldLoad: true,
        shouldReusePendingLoad: false,
    };
}

/**
 * Normalizes an inclusive tooling capture range.
 * @param {object} options Options.
 * @param {unknown} options.startId Start id.
 * @param {unknown} options.endId End id.
 * @param {number} options.maxId Maximum valid id.
 * @returns {{startId: number, endId: number}|null}
 */
export function normalizeToolingCaptureRange({
    startId,
    endId,
    maxId,
} = {}) {
    if (!Number.isInteger(startId) || !Number.isInteger(endId) || !Number.isInteger(maxId)) {
        return null;
    }

    const normalizedStart = Math.min(startId, endId);
    const normalizedEnd = Math.max(startId, endId);

    if (normalizedStart < 0 || normalizedEnd > maxId) {
        return null;
    }

    return {
        startId: normalizedStart,
        endId: normalizedEnd,
    };
}

function buildToolingCaptureStem(baseName, startId, endId) {
    const safeBaseName = String(baseName ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'chat';
    const rangeLabel = startId === endId ? `message-${startId}` : `messages-${startId}-${endId}`;

    return `${safeBaseName}-${rangeLabel}`;
}

/**
 * Builds a stable filename for a tooling capture.
 * @param {object} options Options.
 * @param {unknown} [options.baseName='chat'] Capture source name.
 * @param {number} options.startId Start id.
 * @param {number} options.endId End id.
 * @param {number} [options.partIndex=0] Zero-based image number when the capture is split.
 * @param {number} [options.partCount=1] How many images the capture was split into.
 * @returns {string} PNG filename.
 */
export function buildToolingCaptureFilename({
    baseName = 'chat',
    startId,
    endId,
    partIndex = 0,
    partCount = 1,
} = {}) {
    const stem = buildToolingCaptureStem(baseName, startId, endId);
    if (partCount <= 1) {
        return `${stem}.png`;
    }

    // Padded so file managers list the images in reading order.
    const digits = Math.max(2, String(partCount).length);
    const pad = value => String(value).padStart(digits, '0');
    return `${stem}-part-${pad(partIndex + 1)}-of-${pad(partCount)}.png`;
}

/**
 * Builds the name of the ZIP that holds every image of a split capture.
 * @param {object} options Options.
 * @param {unknown} [options.baseName='chat'] Capture source name.
 * @param {number} options.startId Start id.
 * @param {number} options.endId End id.
 * @returns {string} ZIP filename.
 */
export function buildToolingCaptureArchiveName({ baseName = 'chat', startId, endId } = {}) {
    return `${buildToolingCaptureStem(baseName, startId, endId)}.zip`;
}

/**
 * Resolves the tallest capture the canvas limits can draw without losing sharpness.
 * @param {object} options Options.
 * @param {number} options.width Capture width in CSS pixels.
 * @param {number} options.scale Canvas pixels per CSS pixel.
 * @param {number} options.pixelBudget Most canvas pixels one image may use.
 * @param {number} options.maxCanvasSide Longest allowed canvas side.
 * @returns {number} Height in CSS pixels.
 */
export function resolveToolingCaptureBudgetHeight({ width, scale, pixelBudget, maxCanvasSide }) {
    return Math.floor(Math.min(pixelBudget / (width * scale * scale), maxCanvasSide / scale));
}

/**
 * Resolves how tall one image of a split capture may be. This is the only place that sets it:
 * about three times the width, which reads as one or two phone screens.
 * @param {object} options Options.
 * @param {number} options.width Capture width in CSS pixels.
 * @param {number} options.budgetHeight Height from resolveToolingCaptureBudgetHeight.
 * @returns {number} Height in CSS pixels.
 */
export function resolveToolingCaptureSplitHeight({ width, budgetHeight }) {
    return Math.min(budgetHeight, Math.max(960, 3 * width));
}

/**
 * Packs items into images in order, cutting only between items. An item taller than the limit
 * gets an image of its own.
 * @param {object} options Options.
 * @param {number[]} options.heights Item heights.
 * @param {number} [options.gap=0] Space between neighbouring items.
 * @param {number} options.maxHeight Tallest allowed stack of items.
 * @returns {{first: number, last: number, height: number}[]} Inclusive item ranges.
 */
export function planToolingCaptureParts({ heights, gap = 0, maxHeight }) {
    const parts = [];
    heights.forEach((height, index) => {
        const part = parts.at(-1);
        if (part && part.height + gap + height <= maxHeight) {
            part.last = index;
            part.height += gap + height;
            return;
        }

        parts.push({ first: index, last: index, height });
    });
    return parts;
}

/**
 * Resolves whether tooling capture should wait for assets and for how long.
 * @param {object} options Options.
 * @param {unknown} [options.assetCount=0] Number of assets in the capture surface.
 * @param {unknown} [options.timeoutMs=2000] Maximum wait time.
 * @returns {{shouldWait: boolean, timeoutMs: number}}
 */
export function resolveToolingAssetWait({
    assetCount = 0,
    timeoutMs = 2000,
} = {}) {
    const normalizedAssetCount = Math.max(0, normalizeNumber(assetCount) ?? 0);
    const normalizedTimeoutMs = Math.max(0, normalizeNumber(timeoutMs) ?? 0);

    return {
        shouldWait: normalizedAssetCount > 0,
        timeoutMs: normalizedTimeoutMs,
    };
}
