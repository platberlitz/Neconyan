import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCreatorTipPlacement } from '../public/scripts/creator/viewport.js';

function renderedBox(anchor, placement, naturalWidth, rtl = false) {
    const width = placement.maxInlineSize ?? naturalWidth;
    const left = rtl
        ? anchor.right - placement.insetInlineStart - width
        : anchor.left + placement.insetInlineStart;
    const right = left + width;
    const arrowCenter = rtl ? right - placement.arrow : left + placement.arrow;
    return { left, right, width, arrowCenter };
}

test('Catelier help tip placement: desktop right-aligned Web search ? stays inside card and viewport', () => {
    const bounds = { left: 274, right: 1244 };
    const anchor = { left: 1212, right: 1232 };
    const center = 1222;
    const tipWidth = 300;
    const viewportWidth = 1264;
    const placement = computeCreatorTipPlacement({ bounds, anchor, center, tipWidth, viewportWidth });
    const box = renderedBox(anchor, placement, tipWidth);

    assert.equal(placement.maxInlineSize, null);
    assert.ok(box.left >= bounds.left + 8);
    assert.ok(box.right <= bounds.right - 8);
    assert.ok(box.left >= 8);
    assert.ok(box.right <= viewportWidth - 8);
    assert.equal(box.arrowCenter, center);
});

test('Catelier help tip placement: 393px phone right-aligned Web search ? stays inside card and viewport', () => {
    const bounds = { left: 29, right: 364 };
    const anchor = { left: 332, right: 352 };
    const center = 342;
    const tipWidth = 300;
    const viewportWidth = 393;
    const placement = computeCreatorTipPlacement({ bounds, anchor, center, tipWidth, viewportWidth });
    const box = renderedBox(anchor, placement, tipWidth);

    assert.equal(placement.maxInlineSize, null);
    assert.equal(box.left, 56);
    assert.equal(box.right, 356);
    assert.ok(box.left >= bounds.left + 8);
    assert.ok(box.right <= bounds.right - 8);
    assert.ok(box.left >= 8);
    assert.ok(box.right <= viewportWidth - 8);
    assert.equal(box.arrowCenter, center);
});

test('Catelier help tip placement: left-aligned Reference context ? and global lorebooks ? fit on desktop and phone', () => {
    const cases = [
        { name: 'desktop reference', bounds: { left: 274, right: 1244 }, anchor: { left: 420, right: 440 }, center: 430, viewportWidth: 1264 },
        { name: 'phone reference', bounds: { left: 29, right: 364 }, anchor: { left: 175, right: 195 }, center: 185, viewportWidth: 393 },
        { name: 'desktop global', bounds: { left: 274, right: 1244 }, anchor: { left: 486, right: 506 }, center: 496, viewportWidth: 1264 },
        { name: 'phone global', bounds: { left: 29, right: 364 }, anchor: { left: 241, right: 261 }, center: 251, viewportWidth: 393 },
    ];
    for (const item of cases) {
        const placement = computeCreatorTipPlacement({ ...item, tipWidth: 300 });
        const box = renderedBox(item.anchor, placement, 300);
        assert.equal(placement.maxInlineSize, null, item.name);
        assert.ok(box.left >= item.bounds.left + 8, item.name);
        assert.ok(box.right <= item.bounds.right - 8, item.name);
        assert.ok(box.left >= 8, item.name);
        assert.ok(box.right <= item.viewportWidth - 8, item.name);
        assert.equal(box.arrowCenter, item.center, item.name);
    }
});

test('Catelier help tip placement: narrow container shrinks tooltip with maxInlineSize', () => {
    const bounds = { left: 20, right: 280 };
    const anchor = { left: 248, right: 268 };
    const center = 258;
    const tipWidth = 262;
    const viewportWidth = 320;
    const placement = computeCreatorTipPlacement({ bounds, anchor, center, tipWidth, viewportWidth });
    const box = renderedBox(anchor, placement, tipWidth);

    assert.equal(placement.maxInlineSize, 244);
    assert.equal(box.left, 28);
    assert.equal(box.right, 272);
    assert.ok(box.left >= bounds.left + 8);
    assert.ok(box.right <= bounds.right - 8);
    assert.ok(box.left >= 8);
    assert.ok(box.right <= viewportWidth - 8);
});

test('Catelier help tip placement: container extending past viewport edge clamps to viewport', () => {
    const bounds = { left: 960, right: 1320 };
    const anchor = { left: 1250, right: 1270 };
    const center = 1260;
    const tipWidth = 300;
    const viewportWidth = 1280;
    const placement = computeCreatorTipPlacement({ bounds, anchor, center, tipWidth, viewportWidth });
    const box = renderedBox(anchor, placement, tipWidth);

    assert.equal(placement.maxInlineSize, null);
    assert.ok(box.left >= bounds.left + 8);
    assert.ok(box.right <= viewportWidth - 8);
    assert.equal(box.right, 1272);
    assert.equal(box.arrowCenter, center);
});

test('Catelier help tip placement: corner ? clamps pointer arrow inside rounded border radius', () => {
    const bounds = { left: 29, right: 364 };
    const tipWidth = 300;
    const viewportWidth = 393;

    const rightEdge = computeCreatorTipPlacement({
        bounds,
        anchor: { left: 352, right: 372 },
        center: 362,
        tipWidth,
        viewportWidth,
    });
    assert.ok(rightEdge.arrow >= 12 && rightEdge.arrow <= tipWidth - 12);
    assert.equal(rightEdge.arrow, 288);

    const leftEdge = computeCreatorTipPlacement({
        bounds,
        anchor: { left: 21, right: 41 },
        center: 31,
        tipWidth,
        viewportWidth,
    });
    assert.ok(leftEdge.arrow >= 12 && leftEdge.arrow <= tipWidth - 12);
    assert.equal(leftEdge.arrow, 12);
});

test('Catelier help tip placement: RTL computes logical insetInlineStart and arrow from right edge', () => {
    const bounds = { left: 274, right: 1244 };
    const tipWidth = 300;
    const viewportWidth = 1264;

    const leftAnchored = computeCreatorTipPlacement({
        bounds,
        anchor: { left: 286, right: 306 },
        center: 296,
        tipWidth,
        viewportWidth,
        rtl: true,
    });
    const leftBox = renderedBox({ left: 286, right: 306 }, leftAnchored, tipWidth, true);
    assert.ok(leftBox.left >= bounds.left + 8);
    assert.ok(leftBox.right <= bounds.right - 8);
    assert.equal(leftBox.arrowCenter, 296);

    const rightAnchored = computeCreatorTipPlacement({
        bounds,
        anchor: { left: 1180, right: 1200 },
        center: 1190,
        tipWidth,
        viewportWidth,
        rtl: true,
    });
    const rightBox = renderedBox({ left: 1180, right: 1200 }, rightAnchored, tipWidth, true);
    assert.ok(rightBox.left >= bounds.left + 8);
    assert.ok(rightBox.right <= bounds.right - 8);
    assert.equal(rightBox.arrowCenter, 1190);
});

test('Catelier help tip placement: degenerate and off-screen containers fall back to viewport bounds', () => {
    const inverted = computeCreatorTipPlacement({
        bounds: { left: 400, right: 300 },
        anchor: { left: 340, right: 360 },
        center: 350,
        tipWidth: 300,
        viewportWidth: 393,
    });
    const invertedBox = renderedBox({ left: 340, right: 360 }, inverted, 300);
    assert.ok(invertedBox.left >= 8);
    assert.ok(invertedBox.right <= 393 - 8);

    const zeroWidthIntersection = computeCreatorTipPlacement({
        bounds: { left: 377, right: 393 },
        anchor: { left: 375, right: 395 },
        center: 385,
        tipWidth: 300,
        viewportWidth: 393,
    });
    const zeroBox = renderedBox({ left: 375, right: 395 }, zeroWidthIntersection, 300);
    assert.ok(zeroBox.left >= 8);
    assert.ok(zeroBox.right <= 393 - 8);

    const offscreen = computeCreatorTipPlacement({
        bounds: { left: 1400, right: 1700 },
        anchor: { left: 1500, right: 1520 },
        center: 1510,
        tipWidth: 300,
        viewportWidth: 1280,
    });
    const offscreenBox = renderedBox({ left: 1500, right: 1520 }, offscreen, 300);
    assert.ok(offscreenBox.left >= 8);
    assert.ok(offscreenBox.right <= 1280 - 8);
});
