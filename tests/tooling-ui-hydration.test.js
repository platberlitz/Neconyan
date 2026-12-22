import { describe, expect, test } from '@jest/globals';

import {
    TOOLING_UI_HYDRATION_STATUS,
    buildToolingCaptureArchiveName,
    buildToolingCaptureFilename,
    normalizeToolingCaptureRange,
    planToolingCaptureParts,
    resolveLazyToolingLibraryHydration,
    resolveToolingAssetWait,
    resolveToolingCaptureBudgetHeight,
    resolveToolingCaptureSplitHeight,
} from '../public/scripts/tooling-ui-hydration/index.js';

describe('tooling UI hydration helper', () => {
    test('resolves already-loaded lazy library state', () => {
        expect(resolveLazyToolingLibraryHydration({
            isLoaded: true,
            hasPendingLoad: true,
        })).toEqual({
            status: TOOLING_UI_HYDRATION_STATUS.READY,
            shouldLoad: false,
            shouldReusePendingLoad: false,
        });
    });

    test('reuses pending lazy library loads', () => {
        expect(resolveLazyToolingLibraryHydration({
            isLoaded: false,
            hasPendingLoad: true,
        })).toEqual({
            status: TOOLING_UI_HYDRATION_STATUS.REUSE_PENDING,
            shouldLoad: false,
            shouldReusePendingLoad: true,
        });
    });

    test('requests lazy library load when missing and not pending', () => {
        expect(resolveLazyToolingLibraryHydration()).toEqual({
            status: TOOLING_UI_HYDRATION_STATUS.LOAD,
            shouldLoad: true,
            shouldReusePendingLoad: false,
        });
    });

    test('normalizes inclusive capture ranges', () => {
        expect(normalizeToolingCaptureRange({
            startId: 4,
            endId: 2,
            maxId: 8,
        })).toEqual({
            startId: 2,
            endId: 4,
        });

        expect(normalizeToolingCaptureRange({
            startId: -1,
            endId: 2,
            maxId: 8,
        })).toBeNull();

        expect(normalizeToolingCaptureRange({
            startId: 2,
            endId: 9,
            maxId: 8,
        })).toBeNull();

        expect(normalizeToolingCaptureRange({
            startId: 2.5,
            endId: 3,
            maxId: 8,
        })).toBeNull();
    });

    test('builds sanitized capture filenames', () => {
        expect(buildToolingCaptureFilename({
            baseName: 'My Cool Chat!',
            startId: 3,
            endId: 3,
        })).toBe('my-cool-chat-message-3.png');

        expect(buildToolingCaptureFilename({
            baseName: '***',
            startId: 2,
            endId: 5,
        })).toBe('chat-messages-2-5.png');
    });

    test('waits for tooling assets only when assets exist', () => {
        expect(resolveToolingAssetWait({
            assetCount: 0,
            timeoutMs: 2000,
        })).toEqual({
            shouldWait: false,
            timeoutMs: 2000,
        });

        expect(resolveToolingAssetWait({
            assetCount: 3,
            timeoutMs: '1500',
        })).toEqual({
            shouldWait: true,
            timeoutMs: 1500,
        });
    });

    test('numbers the images of a split capture and names its archive', () => {
        const range = { baseName: 'My Cool Chat!', startId: 2, endId: 5 };

        expect(buildToolingCaptureFilename({ ...range, partIndex: 0, partCount: 1 })).toBe('my-cool-chat-messages-2-5.png');
        expect(buildToolingCaptureFilename({ ...range, partIndex: 0, partCount: 4 })).toBe('my-cool-chat-messages-2-5-part-01-of-04.png');
        expect(buildToolingCaptureFilename({ ...range, partIndex: 6, partCount: 120 })).toBe('my-cool-chat-messages-2-5-part-007-of-120.png');
        expect(buildToolingCaptureArchiveName(range)).toBe('my-cool-chat-messages-2-5.zip');
    });

    test('finds the tallest capture that stays sharp', () => {
        expect(resolveToolingCaptureBudgetHeight({ width: 393, scale: 1, pixelBudget: 4_000_000, maxCanvasSide: 16_384 })).toBe(10_178);
        expect(resolveToolingCaptureBudgetHeight({ width: 800, scale: 2, pixelBudget: 16_000_000, maxCanvasSide: 32_767 })).toBe(5000);
        expect(resolveToolingCaptureBudgetHeight({ width: 100, scale: 1, pixelBudget: 4_000_000, maxCanvasSide: 16_384 })).toBe(16_384);
    });

    test('keeps split images about three widths tall within the sharpness limit', () => {
        expect(resolveToolingCaptureSplitHeight({ width: 393, budgetHeight: 10_178 })).toBe(1179);
        expect(resolveToolingCaptureSplitHeight({ width: 300, budgetHeight: 10_178 })).toBe(960);
        expect(resolveToolingCaptureSplitHeight({ width: 1600, budgetHeight: 2500 })).toBe(2500);
    });

    test('packs messages into images in order without cutting one', () => {
        expect(planToolingCaptureParts({ heights: [], maxHeight: 100 })).toEqual([]);
        expect(planToolingCaptureParts({ heights: [30, 30, 40], maxHeight: 100 })).toEqual([{ first: 0, last: 2, height: 100 }]);
        expect(planToolingCaptureParts({ heights: [30, 30, 40], gap: 1, maxHeight: 100 })).toEqual([
            { first: 0, last: 1, height: 61 },
            { first: 2, last: 2, height: 40 },
        ]);
        expect(planToolingCaptureParts({ heights: [20, 500, 20, 20], gap: 6, maxHeight: 100 })).toEqual([
            { first: 0, last: 0, height: 20 },
            { first: 1, last: 1, height: 500 },
            { first: 2, last: 3, height: 46 },
        ]);
    });

    test('puts every message in exactly one image', () => {
        const heights = Array.from({ length: 50 }, (_, index) => 20 + (index * 37) % 180);
        const parts = planToolingCaptureParts({ heights, gap: 6, maxHeight: 400 });
        const covered = parts.flatMap(({ first, last }) => Array.from({ length: last - first + 1 }, (_, offset) => first + offset));

        expect(covered).toEqual(heights.map((_, index) => index));
        expect(parts.every(part => part.height <= 400)).toBe(true);
    });
});
