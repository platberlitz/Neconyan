/* global window, document, getComputedStyle, requestAnimationFrame */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, openAccount, openMode, screenshot } from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

test('BK19, BK22 & BK24: blocked tour CSS retries cleanly, Persona/Setup survives Tour Back, Escape restores focus', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    let blockTourCss = true;
    const cssEvents = [];
    page.on('requestfailed', req => {
        if (req.url().includes('neconyan-bk-tour.css')) cssEvents.push(`fail:${req.url()}:${req.failure()?.errorText}`);
    });
    page.on('response', res => {
        if (res.url().includes('neconyan-bk-tour.css')) cssEvents.push(`resp:${res.status()}:${res.url()}`);
    });
    await page.route(url => url.pathname.endsWith('/css/neconyan-bk-tour.css'), async route => {
        cssEvents.push(`route:${blockTourCss}:${route.request().url()}`);
        if (blockTourCss) {
            await route.abort('failed');
            return;
        }
        await route.continue();
    });

    await openMode(page);
    const invite = page.locator(`${ROOT} .neconyan-bk-tour-invite`);
    await expect(invite).toBeVisible({ timeout: 15000 });
    const inviteBtn = invite.getByRole('button', { name: 'Take Beau\'s tour' });
    await inviteBtn.click();

    // BK24: failed CSS keeps tour hidden, removes dead stylesheet, keeps invitation visible, shows error, retains trigger focus.
    const dialog = page.locator('#neconyan-bk-tour');
    await expect.poll(() => cssEvents.some(e => e.startsWith('route:true:'))).toBe(true);
    await expect(dialog).toBeHidden();
    const errorNotice = page.locator(`${ROOT} .neconyan-bk-tour-error`);
    await expect(errorNotice).toBeVisible({ timeout: 10000 });
    await expect(invite).toBeVisible();
    const deadLinkCount = await page.locator('#bk-tour-stylesheet').count();
    expect(deadLinkCount).toBe(0);
    const triggerFocused = await inviteBtn.evaluate(el => document.activeElement === el);
    expect(triggerFocused).toBe(true);

    // Retry after unblocking CSS opens tour cleanly and clears error notice.
    blockTourCss = false;
    await inviteBtn.click();
    await expect(dialog).toBeVisible({ timeout: 10000 });
    await expect(errorNotice).toBeHidden();
    await expect(invite).toBeHidden();

    // Enter Setup via Hall button; choose the 'You' step and click a visible Persona option so BK19 tracks player choice.
    await page.locator(`${ROOT} .bk-hall .bk-new-game`).click();
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 15000 });
    await expect(dialog).toHaveAttribute('data-bk-tour-step', 'story');

    // Exercise a real Setup choice on the active Step 2 ('story') panel: click the Surprise Me tab.
    const surpriseTab = page.locator(`${ROOT} .bk-setup [role="tab"]`, { hasText: 'Surprise Me' }).first();
    await surpriseTab.click();
    await expect(surpriseTab).toHaveAttribute('aria-selected', 'true');

    // Return to Step 2 ('story') and press Beau's Back: Setup must remain visible (must NOT click Setup Back to Hall).
    const backBtn = dialog.locator('[data-bk-tour-back]');
    await expect(backBtn).toBeVisible();
    await backBtn.click();
    await expect(dialog).toHaveAttribute('data-bk-tour-step', 'hall');
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeHidden();

    await screenshot(page, info, 'desktop-tour-fixes-setup.png');

    // BK22: Escape in Setup never drops keyboard focus to BODY.bk-open.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const activeInfo = await page.evaluate(() => ({
        tag: document.activeElement?.tagName || '',
        inBody: document.activeElement === document.body,
        inSetup: Boolean(document.activeElement?.closest('#bk-root .bk-setup')),
        isTourBtn: Boolean(document.activeElement?.classList?.contains('neconyan-bk-tour-button')),
    }));
    expect(activeInfo.inBody).toBe(false);
    expect(activeInfo.inSetup || activeInfo.isTourBtn).toBe(true);
    expect(errors).toEqual([]);
});

test('BK20 & BK21: cold Table menu gets one replay before Forfeit on desktop and scrollable short phones', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await openMode(page, false);
    await beginCampaign(page, { phone: false, name: 'Tour Hero', tier: 'alley-cat', length: 'short' });

    const menuBtn = page.locator(`${ROOT} .bk-table-view .bk-menu-button`);
    await expect(menuBtn).toBeVisible({ timeout: 15000 });

    // BK20: cold open via keyboard Enter gets exactly one replay entry before .bk-forfeit.
    await menuBtn.focus();
    await page.keyboard.press('Enter');
    const menu = page.locator(`${ROOT} .bk-table-view .bk-menu`);
    await expect(menu).toBeVisible({ timeout: 10000 });
    await expect(menu.locator('.neconyan-bk-tour-button')).toHaveCount(1);

    const desktopOrder = await menu.evaluate(el => {
        const items = [...el.querySelectorAll('.bk-menu-item')];
        return {
            tourIdx: items.findIndex(item => item.classList.contains('neconyan-bk-tour-button')),
            forfeitIdx: items.findIndex(item => item.classList.contains('bk-forfeit')),
        };
    });
    expect(desktopOrder.tourIdx).toBeGreaterThanOrEqual(0);
    expect(desktopOrder.forfeitIdx).toBeGreaterThan(desktopOrder.tourIdx);
    await screenshot(page, info, 'desktop-tour-fixes-menu.png');

    // BK21: short portrait phone (375x568) constrains menu height with overflow-y:auto and keeps replay reachable.
    await page.setViewportSize({ width: 375, height: 568 });
    const portraitMetrics = await menu.evaluate(el => {
        const style = getComputedStyle(el);
        const btn = el.querySelector('.neconyan-bk-tour-button');
        btn?.scrollIntoView({ block: 'nearest' });
        const menuRect = el.getBoundingClientRect();
        const btnRect = btn?.getBoundingClientRect();
        return {
            overflowY: style.overflowY,
            maxHeight: style.maxHeight,
            menuBottom: Math.round(menuRect.bottom),
            viewportH: window.innerHeight,
            btnBottom: btnRect ? Math.round(btnRect.bottom) : 9999,
            btnVisible: Boolean(btnRect && btnRect.height >= 24 && btnRect.bottom <= menuRect.bottom + 1),
        };
    });
    expect(['auto', 'scroll']).toContain(portraitMetrics.overflowY);
    expect(portraitMetrics.maxHeight).not.toBe('none');
    expect(portraitMetrics.menuBottom).toBeLessThanOrEqual(portraitMetrics.viewportH + 1);
    expect(portraitMetrics.btnVisible).toBe(true);
    await screenshot(page, info, 'phone-375x568-tour-fixes-menu.png');

    // BK21: short landscape phone (667x375) also constrains menu height and keeps replay reachable.
    await page.setViewportSize({ width: 667, height: 375 });
    const landscapeMetrics = await menu.evaluate(el => {
        const style = getComputedStyle(el);
        const btn = el.querySelector('.neconyan-bk-tour-button');
        btn?.scrollIntoView({ block: 'nearest' });
        const menuRect = el.getBoundingClientRect();
        const btnRect = btn?.getBoundingClientRect();
        return {
            overflowY: style.overflowY,
            menuBottom: Math.round(menuRect.bottom),
            viewportH: window.innerHeight,
            btnVisible: Boolean(btnRect && btnRect.height >= 24 && btnRect.bottom <= menuRect.bottom + 1),
        };
    });
    expect(['auto', 'scroll']).toContain(landscapeMetrics.overflowY);
    expect(landscapeMetrics.menuBottom).toBeLessThanOrEqual(landscapeMetrics.viewportH + 1);
    expect(landscapeMetrics.btnVisible).toBe(true);
    await screenshot(page, info, 'phone-667x375-tour-fixes-menu.png');

    // Clicking the replay opens Beau's tour on the table step without errors.
    await menu.locator('.neconyan-bk-tour-button').click();
    await expect(page.locator('#neconyan-bk-tour')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#neconyan-bk-tour')).toHaveAttribute('data-bk-tour-step', 'table');
    expect(errors).toEqual([]);
});

for (const [phone, late] of [[true, false], [false, false], [true, true], [false, true]]) {
    test(`the Hall paints New game where it stays, clear of Beau's tour button${late ? ' that comes late' : ''}, on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        const { page } = await openAccount(app, { phone });
        if (late) {
            await page.route(url => url.pathname.endsWith('/css/neconyan-bk-tour.css'), async route => {
                await page.waitForFunction(() => window.newGameTops?.length);
                await page.waitForTimeout(500);
                await route.continue();
            });
        }
        await page.evaluate(() => {
            window.newGameTops = [];
            const channel = new MessageChannel();
            // The message runs after the frame is painted, so this records what the player sees.
            channel.port1.onmessage = () => {
                const button = document.querySelector('#bk-root .bk-new-game');
                const top = button ? Math.round(button.getBoundingClientRect().top) : null;
                if (top !== null && window.newGameTops.at(-1) !== top) window.newGameTops.push(top);
            };
            const tick = () => {
                channel.port2.postMessage(0);
                requestAnimationFrame(tick);
            };
            tick();
        });
        await openMode(page);
        await expect(page.locator(`${ROOT} .bk-hall .neconyan-bk-tour-button`)).toBeVisible();
        await expect(page.locator(`${ROOT} .neconyan-bk-tour-invite`)).toBeVisible();
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => window.newGameTops)).toHaveLength(1);
        // Nothing is kept free for a button that is turned off in Settings.
        const kept = await page.evaluate(() => {
            const titles = document.querySelector('#bk-root .bk-hall-titles');
            titles.querySelector('.neconyan-bk-tour-button').remove();
            const row = () => getComputedStyle(titles, '::after').content;
            const waiting = row();
            document.documentElement.dataset.sbTourButtonsHidden = 'true';
            return [waiting, row()];
        });
        expect(kept).toEqual(['""', 'none']);
    });
}
