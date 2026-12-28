/* global document, getComputedStyle, window */
import { expect, webkit } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { LIVE_SETTINGS } from './boxes-and-kitties-builder-e2e-fixture.js';
import {
    ROOT, beginCampaign, findEncounter, openAccount, openMode, openStudioTab, playToEnd, press, showStudioPreview, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

const DIAG = process.env.BK_SCROLL_DIAG === '1';

async function inspectTouchTarget(page, { scrollerSelector, touchSelector }) {
    return page.evaluate(({ scrollerSel, touchSel }) => {
        const scroller = document.querySelector(scrollerSel);
        const touchEl = document.querySelector(touchSel || scrollerSel);
        if (!scroller || !touchEl) return { ok: false, reason: `missing ${!scroller ? scrollerSel : touchSel}` };
        const r = touchEl.getBoundingClientRect();
        const visLeft = Math.max(0, r.left);
        const visRight = Math.min(window.innerWidth, r.right);
        const visTop = Math.max(0, r.top);
        const visBottom = Math.min(window.innerHeight, r.bottom);
        const visW = Math.max(1, visRight - visLeft);
        const visH = Math.max(1, visBottom - visTop);
        const x = Math.round(visLeft + visW * 0.5);
        const y = Math.round(visTop + Math.min(visH * 0.65, Math.max(visH - 24, 16)));
        const hit = document.elementFromPoint(x, y);
        const touchActions = [];
        for (let node = hit; node && node !== document.documentElement; node = node.parentElement) {
            const cs = getComputedStyle(node);
            if (cs.touchAction && cs.touchAction !== 'auto') {
                touchActions.push(`${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}${node.classList.length ? `.${[...node.classList].slice(0, 2).join('.')}` : ''}=${cs.touchAction}`);
            }
            if (node.id === 'bk-root') break;
        }
        const scrollerStyle = getComputedStyle(scroller);
        return {
            ok: true,
            x,
            y,
            hitSelector: hit ? `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ''}.${[...hit.classList].slice(0, 2).join('.')}` : 'none',
            hitInsideTouch: Boolean(hit && (touchEl === hit || touchEl.contains(hit))),
            scrollTop: Math.round(scroller.scrollTop),
            scrollLeft: Math.round(scroller.scrollLeft),
            scrollHeight: Math.round(scroller.scrollHeight),
            clientHeight: Math.round(scroller.clientHeight),
            overflowY: scrollerStyle.overflowY,
            touchActions,
        };
    }, { scrollerSel: scrollerSelector, touchSel: touchSelector });
}

async function runCdpVerticalSwipe(page, cdp, { scrollerSelector, touchSelector, style = 'clean', distance = 180 }) {
    const info = await inspectTouchTarget(page, { scrollerSelector, touchSelector });
    if (!info.ok) return { ...info, moved: 0, preventedCount: 0, firstPrevented: false };

    await page.evaluate(() => {
        window.__bkTouchLog = [];
        window.__bkTouchListener = event => {
            window.__bkTouchLog.push({
                defaultPrevented: Boolean(event.defaultPrevented),
                cancelable: Boolean(event.cancelable),
            });
        };
        window.addEventListener('touchmove', window.__bkTouchListener, { capture: false, passive: true });
    });

    const { x, y } = info;
    const steps = [];
    if (style === 'diagonal-start') {
        // Real thumb vertical swipe: sub-threshold horizontal micro-jitter first,
        // then mild diagonal arc before travelling vertically.
        steps.push({ x: x + 2, y: y - 1 });
        steps.push({ x: x + 5, y: y - 12 });
        for (let i = 1; i <= 10; i += 1) {
            steps.push({ x: x + 5, y: Math.round(y - 12 - (distance * i) / 10) });
        }
    } else if (style === 'boundary-wobble') {
        steps.push({ x, y: y + 2 });
        for (let i = 1; i <= 10; i += 1) {
            steps.push({ x, y: Math.round(y - (distance * i) / 10) });
        }
    } else {
        for (let i = 1; i <= 10; i += 1) {
            steps.push({ x, y: Math.round(y - (distance * i) / 10) });
        }
    }

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    for (const pt of steps) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] });
        await page.waitForTimeout(16);
    }
    await page.waitForTimeout(80);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(240);

    const after = await page.evaluate(sel => {
        window.removeEventListener('touchmove', window.__bkTouchListener, { capture: false });
        const log = window.__bkTouchLog || [];
        const scroller = document.querySelector(sel);
        return {
            scrollTopAfter: scroller ? Math.round(scroller.scrollTop) : 0,
            moveCount: log.length,
            preventedCount: log.filter(entry => entry.defaultPrevented).length,
            firstPrevented: Boolean(log[0]?.defaultPrevented),
        };
    }, scrollerSelector);

    return {
        ...info,
        ...after,
        style,
        moved: after.scrollTopAfter - info.scrollTop,
    };
}

const LONG_OPENING = [
    'Rain has turned the track across Greyheather Moor to soup, and Sir Hesketh Marr has stopped pretending his knee does not hurt. He leads the grey mare by the bridle, counts the milestones under his breath and loses count again at the ninth. Wren Ashdown walks on the other side with the crown wrapped in a flour sack, feeling every point of it through the cloth.',
    'Behind them the bells of Saint Ailsa have been ringing since dusk. Nobody rings bells that long for a wedding. Somewhere between the third peal and the fourth, the old knight says what both of them have been thinking: the regent knows, the gates are shut, and every ferryman on the Tarne has been paid to look at faces.',
    'The hedge ahead is older than the road. Thorns as long as a finger lean over a gate that has not been painted in a generation, and a lantern hangs from the post with its glass still warm. There is one set of boot prints in the mud. They go in; they do not come out again, and the rain has only just begun to fill them.',
    'Sir Hesketh loosens his sword in its scabbard, not quite drawing it. \u2018Somebody was here within the hour,\u2019 he murmurs, \u2018and somebody wanted us to see the light.\u2019 The mare lays her ears flat. In the sack the crown gives a small, clear note, like a glass struck with a spoon, and the latch of the gate lifts by itself.',
];

/** A story page on a phone never scrolls inside itself: what does not fit goes on over the next page. */
async function storyPageFits(page, message) {
    await expect.poll(() => page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`).evaluate(slide => ({
        words: slide.textContent.trim().length > 0,
        over: Math.max(0, slide.scrollHeight - slide.clientHeight - 1),
        overflow: getComputedStyle(slide).overflowY,
    })), { message }).toEqual({ words: true, over: 0, overflow: 'clip' });
}

// Adds filler with `fill` (run in the page) until `scrollerSelector` can scroll, and requires that
// to hold for two checks 300ms apart, so a late redraw cannot take the overflow away mid-gesture.
async function keepScrollable(page, scrollerSelector, fill) {
    const scrollable = selector => {
        const node = document.querySelector(selector);
        return Boolean(node && node.scrollHeight > node.clientHeight + 40);
    };
    await expect.poll(async () => {
        await page.evaluate(fill);
        if (!await page.evaluate(scrollable, scrollerSelector)) return false;
        await page.waitForTimeout(300);
        return page.evaluate(scrollable, scrollerSelector);
    }, { message: `${scrollerSelector} never became scrollable`, timeout: 15000 }).toBe(true);
}

async function runDomTouchGuardCheck(page, { scrollerSelector, touchSelector, style = 'clean', distance = 120, directTarget = false }) {
    return page.evaluate(({ scrollerSel, touchSel, gestureStyle, dist, useDirect }) => {
        const scroller = document.querySelector(scrollerSel);
        const touchEl = document.querySelector(touchSel || scrollerSel);
        if (!scroller || !touchEl) return { ok: false, reason: `missing ${!scroller ? scrollerSel : touchSel}` };
        const r = touchEl.getBoundingClientRect();
        const visLeft = Math.max(0, r.left);
        const visRight = Math.min(window.innerWidth, r.right);
        const visTop = Math.max(0, r.top);
        const visBottom = Math.min(window.innerHeight, r.bottom);
        const visW = Math.max(1, visRight - visLeft);
        const visH = Math.max(1, visBottom - visTop);
        const x = Math.round(visLeft + visW * 0.5);
        const y = Math.round(visTop + Math.min(visH * 0.65, Math.max(visH - 24, 16)));
        const hit = useDirect ? touchEl : (document.elementFromPoint(x, y) || touchEl);

        const touchActions = [];
        for (let node = hit; node && node !== document.documentElement; node = node.parentElement) {
            const cs = getComputedStyle(node);
            if (cs.touchAction && cs.touchAction !== 'auto') {
                touchActions.push(`${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}${node.classList.length ? `.${[...node.classList].slice(0, 2).join('.')}` : ''}=${cs.touchAction}`);
            }
            if (node.id === 'bk-root') break;
        }

        const makeTouch = (tx, ty) => ({
            identifier: 1,
            target: hit,
            clientX: tx,
            clientY: ty,
            pageX: tx,
            pageY: ty,
            screenX: tx,
            screenY: ty,
        });
        const fire = (type, tx, ty) => {
            const touch = makeTouch(tx, ty);
            const active = type === 'touchend' ? [] : [touch];
            const ev = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(ev, 'touches', { value: active, configurable: true });
            Object.defineProperty(ev, 'targetTouches', { value: active, configurable: true });
            Object.defineProperty(ev, 'changedTouches', { value: [touch], configurable: true });
            hit.dispatchEvent(ev);
            return ev.defaultPrevented;
        };

        const moves = [];
        fire('touchstart', x, y);
        if (gestureStyle === 'diagonal-start') {
            moves.push(fire('touchmove', x + 2, y - 1));
            moves.push(fire('touchmove', x + 2, y - 32));
            moves.push(fire('touchmove', x + 2, y - dist));
        } else if (gestureStyle === 'boundary-wobble') {
            moves.push(fire('touchmove', x, y + 1));
            moves.push(fire('touchmove', x, y - 32));
            moves.push(fire('touchmove', x, y - dist));
        } else if (gestureStyle === 'horizontal') {
            moves.push(fire('touchmove', x - 70, y + 4));
        } else if (gestureStyle === 'pull-down') {
            moves.push(fire('touchmove', x + 2, y + 40));
        } else {
            moves.push(fire('touchmove', x, y - 24));
            moves.push(fire('touchmove', x, y - dist));
        }
        fire('touchend', x, y);

        const prevTop = scroller.scrollTop;
        scroller.scrollTop = 48;
        const canMove = scroller.scrollTop > prevTop;
        scroller.scrollTop = prevTop;

        return {
            ok: true,
            style: gestureStyle,
            scrollHeight: Math.round(scroller.scrollHeight),
            clientHeight: Math.round(scroller.clientHeight),
            overflowY: getComputedStyle(scroller).overflowY,
            canMove,
            moves,
            preventedCount: moves.filter(Boolean).length,
            firstPrevented: Boolean(moves[0]),
            touchActions,
        };
    }, { scrollerSel: scrollerSelector, touchSel: touchSelector, gestureStyle: style, dist: distance, useDirect: directTarget });
}

async function openStudioFromTable(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
}

async function pickPresetAndReturn(page, phone, preset) {
    await openStudioFromTable(page, phone);
    await openStudioTab(page, 'layout', phone);
    const targetBtn = page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='phone']`);
    if (await targetBtn.getAttribute('aria-pressed') !== 'true') {
        await press(page, targetBtn, phone);
    }
    const card = page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${preset}']`);
    await card.scrollIntoViewIfNeeded();
    await press(page, card, phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await settleCssTransitions(page);
}

test('Chromium 393x852 touch: first-swipe scrolling across every Boxes & Kitties surface', async ({ app }) => {
    test.setTimeout(360000);
    const { page } = await openAccount(app, { phone: true });
    const cdp = await page.context().newCDPSession(page);
    await openMode(page);

    const results = [];
    const record = (label, res) => {
        results.push({ label, ...res });
        if (DIAG) {
            console.log(`[CHROMIUM] ${label}: moved=${res.moved} prevented=${res.preventedCount}/${res.moveCount} firstPrev=${res.firstPrevented} scroll=${res.scrollTop}->${res.scrollTopAfter} (${res.scrollHeight}/${res.clientHeight} ${res.overflowY}) hit=${res.hitSelector} touchActions=[${(res.touchActions || []).join(', ')}]`);
        }
    };
    const assertScrolled = (label, res) => {
        record(label, res);
        if (!DIAG) {
            expect(res.ok, `${label}: target exists`).toBe(true);
            expect(res.firstPrevented, `${label}: first touchmove not defaultPrevented`).toBe(false);
            expect(res.preventedCount, `${label}: zero touchmoves prevented`).toBe(0);
            expect(res.moved, `${label}: scrolled on first swipe`).toBeGreaterThan(20);
        }
    };

    // 1. Hall: ensure Hall overflows (on a brand-new account with 0 campaigns, add temporary cards so #bk-root overflows)
    await page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        const hall = document.querySelector('#bk-root .bk-hall');
        if (root && hall && root.scrollHeight <= root.clientHeight + 120) {
            const filler = document.createElement('div');
            filler.className = 'bk-scroll-test-filler';
            filler.style.height = '640px';
            hall.appendChild(filler);
        }
        if (root) root.scrollTop = 0;
    });

    for (const style of ['clean', 'diagonal-start', 'boundary-wobble']) {
        await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
        const r = await runCdpVerticalSwipe(page, cdp, { scrollerSelector: '#bk-root', touchSelector: '#bk-root .bk-hall', style });
        assertScrolled(`Hall (${style})`, r);
    }

    // 1b. Hall horizontal rail (if present) should STILL allow vertical scroll of #bk-root!
    const hasRail = await page.locator(`${ROOT} .bk-rail`).count();
    if (hasRail) {
        await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
        const r = await runCdpVerticalSwipe(page, cdp, { scrollerSelector: '#bk-root', touchSelector: '#bk-root .bk-rail', style: 'clean' });
        assertScrolled('Hall starting on .bk-rail', r);
    }
    await page.evaluate(() => { for (const el of document.querySelectorAll('.bk-scroll-test-filler')) el.remove(); });

    // 2. Setup Wizard: touch starts inside .bk-setup-pager .bk-pages!
    await press(page, page.locator(`${ROOT} .bk-new-game`), true);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await settleCssTransitions(page);
    for (const style of ['clean', 'diagonal-start', 'boundary-wobble']) {
        await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
        const r = await runCdpVerticalSwipe(page, cdp, {
            scrollerSelector: '#bk-root',
            touchSelector: '#bk-root .bk-setup-pager .bk-page[data-bk-active="true"]',
            style,
        });
        assertScrolled(`Setup Wizard inside .bk-pages (${style})`, r);
    }

    // 3. Asset Studio (opened from Setup or Table):
    await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
    await press(page, page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='terms']`), true);
    await page.waitForTimeout(250);
    const assetOpenFromSetup = page.locator(`${ROOT} .bk-asset-studio-open`).first();
    if (await assetOpenFromSetup.isVisible().catch(() => false)) {
        await press(page, assetOpenFromSetup, true);
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 20000 });
        await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
        const r = await runCdpVerticalSwipe(page, cdp, { scrollerSelector: '#bk-root', touchSelector: '#bk-root .bk-asset-studio', style: 'diagonal-start' });
        assertScrolled('Asset Studio (diagonal-start)', r);
        await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-back, ${ROOT} .bk-asset-back`).first(), true);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 20000 });
    }

    // Return to Hall and begin a short campaign.
    await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
    await press(page, page.locator(`${ROOT} .bk-setup .bk-back`).first(), true);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 20000 });
    await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'short' });

    // 4. Table - Pages mode: the open page holds its prose without scrolling, across presets.
    for (const preset of ['phantom-stage', 'casebook-column', 'nvl-overlay']) {
        if (preset !== 'phantom-stage') {
            await pickPresetAndReturn(page, true, preset);
        }
        // Go to the first story page.
        const prev = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
        for (let i = 0; i < 8; i += 1) {
            if (await prev.isDisabled()) break;
            await press(page, prev, true);
        }
        await settleCssTransitions(page);
        await storyPageFits(page, `Table [${preset}]`);
    }

    // 4b. Verify horizontal swipe on .bk-story-pager .bk-pages still turns pages!
    await pickPresetAndReturn(page, true, 'phantom-stage');
    const prevBtn = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    for (let i = 0; i < 8; i += 1) {
        if (await prevBtn.isDisabled()) break;
        await press(page, prevBtn, true);
    }
    await settleCssTransitions(page);
    const pageCountBeforeSwipe = await page.locator(`${ROOT} .bk-story-pager .bk-page`).count();
    if (pageCountBeforeSwipe > 1) {
        const trackRect = await page.locator(`${ROOT} .bk-story-pager .bk-pages`).boundingBox();
        const startX = Math.round(trackRect.x + trackRect.width * 0.8);
        const startY = Math.round(trackRect.y + trackRect.height * 0.5);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y: startY, id: 1 }] });
        for (let i = 1; i <= 10; i += 1) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(startX - 220 * i / 10), y: startY, id: 1 }] });
            await page.waitForTimeout(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(350);
        const leftAfter = await page.evaluate(() => Math.round(document.querySelector('#bk-root .bk-story-pager .bk-pages')?.scrollLeft || 0));
        if (DIAG) console.log(`[CHROMIUM] Table horizontal page swipe: scrollLeft=${leftAfter}`);
        if (!DIAG) expect(leftAfter, 'Horizontal page swipe on .bk-pages turns page').toBeGreaterThan(50);
    }

    // 4c. Mobile Table Sheet drawer (.bk-right-inner):
    await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), true);
    await expect(page.locator(`${ROOT} .bk-right`)).toBeVisible();
    await settleCssTransitions(page);
    await page.evaluate(() => {
        const inner = document.querySelector('#bk-root .bk-right-inner');
        if (inner && inner.scrollHeight <= inner.clientHeight + 40) {
            for (let i = 0; i < 8; i += 1) {
                const d = document.createElement('div');
                d.className = 'bk-scroll-test-filler';
                d.style.height = '60px';
                d.textContent = `Sheet extra ${i + 1}`;
                inner.appendChild(d);
            }
        }
        if (inner) inner.scrollTop = 0;
    });
    for (const style of ['clean', 'diagonal-start']) {
        await page.evaluate(() => { document.querySelector('#bk-root .bk-right-inner').scrollTop = 0; });
        const r = await runCdpVerticalSwipe(page, cdp, {
            scrollerSelector: '#bk-root .bk-right-inner',
            touchSelector: '#bk-root .bk-right-inner',
            style,
        });
        assertScrolled(`Table Sheet drawer (${style})`, r);
    }
    await page.evaluate(() => { for (const el of document.querySelectorAll('.bk-scroll-test-filler')) el.remove(); });
    await press(page, page.locator(`${ROOT} .bk-drawer-close`), true);
    await settleCssTransitions(page);

    // 4d. Story Log modal (dialog.bk-relog .bk-relog-body):
    await press(page, page.locator(`${ROOT} .bk-relog-btn`), true);
    await expect(page.locator(`${ROOT} dialog.bk-relog`)).toBeVisible();
    await page.evaluate(() => {
        const body = document.querySelector('#bk-root dialog.bk-relog .bk-relog-body');
        if (body && body.scrollHeight <= body.clientHeight + 40) {
            for (let i = 0; i < 12; i += 1) {
                const p = document.createElement('p');
                p.className = 'bk-scroll-test-filler';
                p.textContent = `Log entry ${i + 1}: A long story log entry that fills the dialog body so scrolling can be tested on touch.`;
                body.appendChild(p);
            }
        }
        if (body) body.scrollTop = 0;
    });
    const relogRes = await runCdpVerticalSwipe(page, cdp, {
        scrollerSelector: '#bk-root dialog.bk-relog .bk-relog-body',
        touchSelector: '#bk-root dialog.bk-relog .bk-relog-body',
        style: 'diagonal-start',
    });
    assertScrolled('Story Log modal (diagonal-start)', relogRes);
    await press(page, page.locator(`${ROOT} dialog.bk-relog .bk-relog-close`), true);

    // 5. Table - Classic scroll mode (data-bk-flow='scroll'):
    await openStudioFromTable(page, true);
    // 5a. On phones Table Studio pins the preview above the cards and scrolls .bk-studio-controls; test first-swipe diagonal-start there.
    await page.evaluate(() => {
        const ctrl = document.querySelector('#bk-root .bk-studio-controls');
        if (ctrl) ctrl.scrollTop = 0;
    });
    const studioCtrlRes = await runCdpVerticalSwipe(page, cdp, {
        scrollerSelector: '#bk-root .bk-studio-controls',
        touchSelector: '#bk-root .bk-studio-controls',
        style: 'diagonal-start',
    });
    assertScrolled('Table Studio controls (diagonal-start)', studioCtrlRes);

    // If the fixed preview pane overflows on this screen height, verify its inner touch scroll works too.
    await showStudioPreview(page, true);
    const previewCanScroll = await page.evaluate(() => {
        const preview = document.querySelector('#bk-root .bk-studio-preview');
        if (!preview) return false;
        preview.scrollTop = 0;
        return preview.scrollHeight > preview.clientHeight + 24;
    });
    if (previewCanScroll) {
        const studioPreviewInnerRes = await runCdpVerticalSwipe(page, cdp, {
            scrollerSelector: '#bk-root .bk-studio-preview',
            touchSelector: '#bk-root .bk-studio-preview',
            style: 'clean',
        });
        assertScrolled('Table Studio preview inner scroll (clean)', studioPreviewInnerRes);
    }

    // 5b. Sprite & Background Studio (Asset Studio):
    const assetOpenBtn = page.locator(`${ROOT} .bk-asset-studio-open`).first();
    if (await assetOpenBtn.isVisible().catch(() => false)) {
        await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
        await press(page, assetOpenBtn, true);
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 20000 });
        await page.evaluate(() => {
            const studio = document.querySelector('#bk-root .bk-asset-studio');
            if (studio && document.querySelector('#bk-root').scrollHeight <= document.querySelector('#bk-root').clientHeight + 80) {
                for (let i = 0; i < 8; i += 1) {
                    const d = document.createElement('div');
                    d.className = 'bk-scroll-test-filler';
                    d.style.height = '80px';
                    d.textContent = `Asset studio filler ${i + 1}`;
                    studio.appendChild(d);
                }
            }
            document.querySelector('#bk-root').scrollTop = 0;
        });
        const assetRes = await runCdpVerticalSwipe(page, cdp, {
            scrollerSelector: '#bk-root',
            touchSelector: '#bk-root .bk-asset-studio',
            style: 'diagonal-start',
        });
        assertScrolled('Asset Studio (diagonal-start)', assetRes);
        await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
        await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-back`).first(), true);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 20000 });
    }

    // Switch flow to Classic scroll and return to Table!
    await openStudioTab(page, 'stage-type', true);
    await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='type.flow'] .bk-studio-segment[data-bk-value='scroll']`), true);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible();
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-flow', 'scroll');
    await settleCssTransitions(page);
    await page.evaluate(() => {
        const story = document.querySelector('#bk-root .bk-story');
        if (story) {
            for (let i = 0; i < 16; i += 1) {
                const p = document.createElement('p');
                p.className = 'bk-scroll-test-filler';
                p.textContent = `Classic scroll turn ${i + 1}: The rain drums steadily against the slate roof as the party considers their next move down the narrow stairwell.`;
                story.appendChild(p);
            }
        }
        const scroller = document.querySelector('#bk-root .bk-manuscript');
        if (scroller) scroller.scrollTop = 0;
    });
    const classicRes = await runCdpVerticalSwipe(page, cdp, {
        scrollerSelector: '#bk-root .bk-manuscript',
        touchSelector: '#bk-root .bk-story',
        style: 'clean',
    });
    assertScrolled('Table Classic scroll mode (clean)', classicRes);

    // Switch back to Book pages before playing to ending & Chronicle
    await openStudioFromTable(page, true);
    await openStudioTab(page, 'stage-type', true);
    await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='type.flow'] .bk-studio-segment[data-bk-value='pages']`), true);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible();
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-flow', 'pages');
    // The setting changes before the table is redrawn, so wait for the page the choices move back to.
    await expect(page.locator(`${ROOT} .bk-page--choices`)).not.toHaveCount(0);

    // 6. Chronicle: play short campaign to end and test vertical scroll inside .bk-pages!
    await playToEnd(page, { phone: true });
    const ending = page.locator(`${ROOT} .bk-ending`);
    await expect(ending).toBeVisible({ timeout: 30000 });
    await press(page, ending.locator('.bk-open-chronicle'), true);
    await expect(page.locator(`${ROOT} .bk-chronicle`)).toBeVisible();
    await page.evaluate(() => {
        const pageEl = document.querySelector('#bk-root .bk-chronicle .bk-page[data-bk-active="true"]');
        if (pageEl) {
            for (let i = 0; i < 12; i += 1) {
                const p = document.createElement('p');
                p.className = 'bk-scroll-test-filler';
                p.textContent = `Chronicle note ${i + 1}: Every deed etched in brass along the archive corridor.`;
                pageEl.appendChild(p);
            }
        }
        document.querySelector('#bk-root').scrollTop = 0;
    });
    const chronRes = await runCdpVerticalSwipe(page, cdp, {
        scrollerSelector: '#bk-root',
        touchSelector: '#bk-root .bk-chronicle .bk-page[data-bk-active="true"]',
        style: 'diagonal-start',
    });
    assertScrolled('Chronicle inside .bk-pages (diagonal-start)', chronRes);

    // 7. Battle mode: start a campaign that hits an encounter, verify .bk-battle-holder & .bk-party-strip vertical scroll!
    await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
    await press(page, page.locator(`${ROOT} .bk-chronicle .bk-back`).first(), true);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 20000 });
    await beginCampaign(page, { phone: true, name: 'Pip Marlow', tier: 'housecat', length: 'standard', gm: 'bella' });
    const foundBattle = await findEncounter(page, true);
    if (foundBattle) {
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), true);
        await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);
        // Verify battle holder and action deck do NOT overlap on phone full-bleed presets!
        const battleRects = await page.evaluate(() => {
            const h = document.querySelector('#bk-root .bk-battle-holder')?.getBoundingClientRect();
            const m = document.querySelector('#bk-root .bk-manuscript')?.getBoundingClientRect();
            return {
                holderBottom: h ? Math.round(h.bottom) : null,
                manuscriptTop: m ? Math.round(m.top) : null,
                holderHeight: h ? Math.round(h.height) : null,
                manuscriptHeight: m ? Math.round(m.height) : null,
            };
        });
        if (DIAG) console.log('[CHROMIUM] Battle rects:', JSON.stringify(battleRects));
        expect(battleRects.holderBottom, 'Battle holder must sit cleanly above manuscript with no overlap').toBeLessThanOrEqual(battleRects.manuscriptTop + 1);
        // Wave 2: phone battle has one scroller, the table's left column, so the plate and deck scroll together.
        const BATTLE_SCROLLER = '#bk-root .bk-table-view .bk-left';
        const nestedScrollers = await page.evaluate(() => [...document.querySelectorAll('#bk-root .bk-table-view *')]
            .filter(el => !el.closest('.bk-right') && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))
            .map(el => el.className));
        expect(nestedScrollers.length, `Phone battle uses one vertical scroller (${nestedScrollers.join(' | ')})`).toBeLessThanOrEqual(1);
        await page.evaluate(() => {
            const m = document.querySelector('#bk-root .bk-manuscript');
            for (let i = 0; i < 10; i += 1) {
                const p = document.createElement('p');
                p.className = 'bk-scroll-test-filler';
                p.textContent = `Battle move note ${i + 1}: Extra tactical card space.`;
                m?.appendChild(p);
            }
            const left = document.querySelector('#bk-root .bk-table-view .bk-left');
            if (left) left.scrollTop = 0;
        });
        const battleRes = await runCdpVerticalSwipe(page, cdp, {
            scrollerSelector: BATTLE_SCROLLER,
            touchSelector: '#bk-root .bk-battle',
            style: 'diagonal-start',
        });
        assertScrolled('Battle plate inside .bk-left (diagonal-start)', battleRes);
        if (await page.locator(`${ROOT} .bk-party-strip`).isVisible().catch(() => false)) {
            await page.evaluate(() => { document.querySelector('#bk-root .bk-table-view .bk-left').scrollTop = 0; });
            const stripRes = await runCdpVerticalSwipe(page, cdp, {
                scrollerSelector: BATTLE_SCROLLER,
                touchSelector: '#bk-root .bk-party-strip',
                style: 'clean',
            });
            assertScrolled('Battle starting on .bk-party-strip (clean)', stripRes);
        }
        await page.evaluate(() => { document.querySelector('#bk-root .bk-table-view .bk-left').scrollTop = 0; });
        const battleDeckRes = await runCdpVerticalSwipe(page, cdp, {
            scrollerSelector: BATTLE_SCROLLER,
            touchSelector: '#bk-root .bk-manuscript',
            style: 'diagonal-start',
        });
        assertScrolled('Battle action deck inside .bk-left (diagonal-start)', battleDeckRes);
    }

    if (DIAG) {
        const failed = results.filter(r => !r.ok || r.firstPrevented || r.preventedCount > 0 || r.moved <= 20);
        console.log(`[CHROMIUM SUMMARY] ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`);
        for (const f of failed) {
            console.log(`  FAIL: ${f.label} -> moved=${f.moved}, firstPrev=${f.firstPrevented}, prev=${f.preventedCount}/${f.moveCount}, overflowY=${f.overflowY}, touchActions=${JSON.stringify(f.touchActions)}`);
        }
        expect(failed.length, 'Diagnostic mode found failing scroll surfaces').toBe(0);
    }
});

test('real Linux WebKit + iOS Safari emulation: touch guard & touch-action allow first-swipe scroll in B&K without breaking #chat guard', async ({ app }) => {
    test.setTimeout(240000);
    await app.account({
        phone: true,
        seedConversation: false,
        activeConnection: false,
        configureSettings: saved => {
            saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
        },
    });
    const browser = await webkit.launch({ headless: true });
    try {
        const context = await browser.newContext({
            ...IPHONE_SAFARI_CONTEXT,
            baseURL: app.url,
            viewport: { width: 393, height: 852 },
            serviceWorkers: 'block',
            reducedMotion: 'reduce',
        });
        const csrf = await (await context.request.get('/csrf-token', { headers: { Connection: 'close' } })).json();
        await context.request.post('/api/users/login', {
            headers: { 'X-CSRF-Token': csrf.token, Connection: 'close' },
            data: { handle: 'default-user', password: '' },
        });
        await installIPhoneSafari(context, { standalone: false });
        const page = await context.newPage();
        await page.route('**/api/server-admin/status', route => route.fulfill({ json: { repository: { isRepo: false } } }));
        await page.addInitScript(() => window.addEventListener('neconyan:ready', () => { window.durableFixtureAppReady = true; }, { once: true }));
        await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
        const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await skip.isVisible().catch(() => false)) {
            await skip.click();
            await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0);
        }
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await applyIOSOnlyCss(page);

        await openMode(page);
        await applyIOSOnlyCss(page);

        const webkitFailures = [];
        const checkWebkit = (label, res, { expectBlocked = false } = {}) => {
            const hasPanXOnly = (res.touchActions || []).some(entry => /=pan-x$/.test(entry));
            if (DIAG) {
                console.log(`[WEBKIT] ${label}: prevented=${res.preventedCount}/${(res.moves || []).length} firstPrev=${res.firstPrevented} canMove=${res.canMove} overflowY=${res.overflowY} panXOnly=${hasPanXOnly} touchActions=[${(res.touchActions || []).join(', ')}]`);
            }
            if (expectBlocked) {
                if (!res.firstPrevented) webkitFailures.push(`${label}: expected blocked but got prevented=false`);
                if (!DIAG) expect(res.firstPrevented, `${label}: expected blocked`).toBe(true);
                return;
            }
            if (!res.ok || res.firstPrevented || res.preventedCount > 0 || !res.canMove || hasPanXOnly) {
                webkitFailures.push(`${label}: ok=${res.ok} firstPrev=${res.firstPrevented} prev=${res.preventedCount} canMove=${res.canMove} panXOnly=${hasPanXOnly}`);
            }
            if (!DIAG) {
                expect(res.ok, `${label}: target exists`).toBe(true);
                expect(res.firstPrevented, `${label}: first touchmove not prevented`).toBe(false);
                expect(res.preventedCount, `${label}: zero touchmoves prevented`).toBe(0);
                expect(res.canMove, `${label}: scroller can move`).toBe(true);
                expect(hasPanXOnly, `${label}: no pan-x-only ancestor blocking pan-y`).toBe(false);
            }
        };

        // 1. Hall (ensure overflow when account has 0 campaigns yet). The Hall draws after openMode
        // returns and redraws as its lists arrive, so the filler goes in once the Hall is there and is
        // put back until the Hall really scrolls; a surface with nothing to scroll is rightly guarded.
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await keepScrollable(page, '#bk-root', () => {
            const hall = document.querySelector('#bk-root .bk-hall');
            if (!hall || hall.querySelector('.bk-scroll-test-filler')) return;
            const filler = document.createElement('div');
            filler.className = 'bk-scroll-test-filler';
            filler.style.height = '640px';
            hall.appendChild(filler);
        });
        for (const style of ['clean', 'diagonal-start', 'boundary-wobble']) {
            await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
            checkWebkit(`Hall (${style})`, await runDomTouchGuardCheck(page, { scrollerSelector: '#bk-root', touchSelector: '#bk-root .bk-hall', style }));
        }
        await page.evaluate(() => { for (const el of document.querySelectorAll('.bk-scroll-test-filler')) el.remove(); });

        // 2. Setup Wizard inside .bk-pages
        await press(page, page.locator(`${ROOT} .bk-new-game`), true);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        for (const style of ['clean', 'diagonal-start', 'boundary-wobble']) {
            await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
            checkWebkit(`Setup inside .bk-pages (${style})`, await runDomTouchGuardCheck(page, {
                scrollerSelector: '#bk-root',
                touchSelector: '#bk-root .bk-setup-pager .bk-page[data-bk-active="true"]',
                style,
            }));
        }

        // 3. Begin campaign -> Table (Pages mode)
        await page.evaluate(() => { document.querySelector('#bk-root').scrollTop = 0; });
        await press(page, page.locator(`${ROOT} .bk-setup .bk-back`).first(), true);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await beginCampaign(page, { phone: true, tier: 'alley-cat', length: 'short' });
        const prev = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
        for (let i = 0; i < 8; i += 1) {
            if (await prev.isDisabled()) break;
            await press(page, prev, true);
        }
        await storyPageFits(page, 'Table');

        // 4. Table Classic scroll mode
        await openStudioFromTable(page, true);
        await openStudioTab(page, 'stage-type', true);
        await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='type.flow'] .bk-studio-segment[data-bk-value='scroll']`), true);
        await press(page, page.locator(`${ROOT} .bk-studio-back`), true);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 20000 });
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-flow', 'scroll');
        await page.evaluate(() => {
            const story = document.querySelector('#bk-root .bk-story');
            if (story) {
                for (let i = 0; i < 16; i += 1) {
                    const p = document.createElement('p');
                    p.className = 'bk-scroll-test-filler';
                    p.textContent = `WebKit classic scroll ${i + 1}: Long multi-turn entry.`;
                    story.appendChild(p);
                }
            }
            const scroller = document.querySelector('#bk-root .bk-manuscript');
            if (scroller) scroller.scrollTop = 0;
        });
        checkWebkit('Table Classic scroll (clean)', await runDomTouchGuardCheck(page, {
            scrollerSelector: '#bk-root .bk-manuscript',
            touchSelector: '#bk-root .bk-story',
            style: 'clean',
        }));

        // 5. Normal Neconyan mobile shell (#chat): verify guard still blocks horizontal pan & top pull-down!
        await page.evaluate(() => window.NeconyanShell.activateMode('roleplay'));
        await page.waitForTimeout(250);
        await page.evaluate(() => {
            const chat = document.querySelector('#chat');
            if (chat) {
                chat.style.display = 'block';
                chat.style.height = '400px';
                if (chat.scrollHeight <= chat.clientHeight + 40) {
                    const spacer = document.createElement('div');
                    spacer.className = 'bk-chat-test-spacer';
                    spacer.style.height = '1800px';
                    chat.appendChild(spacer);
                }
                chat.scrollTop = 0;
            }
        });
        checkWebkit('Normal #chat vertical scroll allowed', await runDomTouchGuardCheck(page, {
            scrollerSelector: '#chat',
            touchSelector: '#chat',
            style: 'clean',
            directTarget: true,
        }));
        checkWebkit('Normal #chat horizontal pan STILL blocked', await runDomTouchGuardCheck(page, {
            scrollerSelector: '#chat',
            touchSelector: '#chat',
            style: 'horizontal',
            directTarget: true,
        }), { expectBlocked: true });
        checkWebkit('Normal #chat top pull-down STILL blocked', await runDomTouchGuardCheck(page, {
            scrollerSelector: '#chat',
            touchSelector: '#chat',
            style: 'pull-down',
            directTarget: true,
        }), { expectBlocked: true });

        if (DIAG) {
            console.log(`[WEBKIT SUMMARY] ${webkitFailures.length} failures`);
            for (const f of webkitFailures) console.log(`  FAIL: ${f}`);
            expect(webkitFailures.length, 'WebKit diagnostic mode found failures').toBe(0);
        }

        await context.close();
    } finally {
        await browser.close();
    }
});

test('a long reply of several paragraphs fits every page of a phone in Phantom Stage, Casebook Column and NVL Overlay', async ({ app }) => {
    test.setTimeout(300000);
    app.provider.mode.reply = body => {
        const prompt = body.messages.map(message => String(message.content)).join('\n');
        const content = /Open the story\./i.test(prompt) ? LONG_OPENING.join('\n\n') : '{}';
        return { id: 'long-opening', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] };
    };
    const { page } = await openAccount(app, { phone: true, activeConnection: true, configureSettings: LIVE_SETTINGS });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openMode(page);
    await beginCampaign(page, { phone: true, name: 'Wren Ashdown' });
    await waitForChoices(page);
    const active = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
    const letters = text => text.replace(/[^\p{L}\p{N}]/gu, '');
    for (const preset of ['phantom-stage', 'casebook-column', 'nvl-overlay']) {
        await pickPresetAndReturn(page, true, preset);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
        const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
        for (let i = 0; i < 40 && !await previous.isDisabled(); i += 1) await press(page, previous, true);
        await settleCssTransitions(page);
        let read = '';
        let pages = 0;
        for (; pages < 40 && await active.getAttribute('data-bk-page-kind') !== 'choices'; pages += 1) {
            await storyPageFits(page, `${preset}, page ${pages + 1}`);
            await expect(active).not.toHaveClass(/bk-page--full-content/);
            read += (await active.locator('.bk-bubble-text').allInnerTexts()).join(' ');
            await press(page, page.locator(`${ROOT} .bk-story-pager .bk-pager-next`), true);
        }
        expect(pages, `${preset}: the reply takes several pages`).toBeGreaterThan(2);
        expect(letters(read), `${preset}: every word is read`).toContain(letters(LONG_OPENING.join(' ')));
    }
});
