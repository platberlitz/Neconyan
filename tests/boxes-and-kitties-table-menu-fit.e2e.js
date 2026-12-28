/* global document, innerHeight */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';

// The table menu, on desktop with the Chatroom's rows in it: as tall as its rows in an ordinary window, and scrolling
// inside a window too short for it, so the last row can always be reached. On a phone the tab bar stays below it.

test('the desktop table menu scrolls only when the window is too short for it', async ({ app }, info) => {
    test.setTimeout(240000);
    const { account, page } = await openAccount(app, { activeConnection: true });
    await openMode(page);
    await beginCampaign(page);
    const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
    await account.context.request.put(`/api/boxes-and-kitties/campaigns/${id}/chatroom`, { headers: account.headers, data: { revision: 0, enabled: true } });
    await expect(page.locator(`${ROOT} .bk-room-tab[data-bk-tab='chatroom']`)).toBeVisible();
    const menu = page.locator(`${ROOT} .bk-menu`);
    const measure = () => menu.evaluate(node => {
        const box = node.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, width: box.width, height: box.height, content: node.scrollHeight, shown: node.clientHeight, window: innerHeight };
    });
    await press(page, page.locator(`${ROOT} .bk-menu-button`), false);
    await expect(menu.locator('.bk-menu-chatroom-off')).toBeVisible();
    await expect(menu.locator('.bk-menu-chatroom-style')).toBeVisible();
    await expect(menu.locator('.bk-menu-keep-build')).toBeVisible();
    await settle(page);
    await screenshot(page, info, 'desktop-table-menu-900');
    const tall = await measure();
    if (process.env.BK_FIT_LOG) console.log(JSON.stringify(tall));
    expect(tall.content).toBe(tall.shown);
    expect(tall.bottom).toBeLessThanOrEqual(tall.window);

    await page.setViewportSize({ width: 1280, height: 600 });
    await settle(page);
    await screenshot(page, info, 'desktop-table-menu-600');
    const short = await measure();
    if (process.env.BK_FIT_LOG) console.log(JSON.stringify(short));
    expect(short.bottom).toBeLessThanOrEqual(short.window);
    expect(short.content).toBeGreaterThan(short.shown);
    expect(short.width).toBeCloseTo(tall.width, 0);
    const last = menu.locator('.bk-menu-item:visible').last();
    await last.focus();
    const reached = await last.evaluate(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) && box.bottom <= innerHeight;
    });
    expect(reached).toBe(true);
    await screenshot(page, info, 'desktop-table-menu-600-end');
});

test('the phone table menu ends above the tab bar, so its last row can be pressed', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true, activeConnection: true });
    await openMode(page);
    await beginCampaign(page, { phone: true });
    const menu = page.locator(`${ROOT} .bk-menu`);
    await press(page, page.locator(`${ROOT} .bk-menu-button`), true);
    const measure = () => menu.evaluate(node => ({
        bottom: node.getBoundingClientRect().bottom, tabs: document.querySelector('#bk-root .bk-tabs').getBoundingClientRect().top,
        content: node.scrollHeight, shown: node.clientHeight,
    }));
    await settle(page);
    const tall = await measure();
    expect(tall.content).toBe(tall.shown);
    expect(tall.bottom).toBeLessThanOrEqual(tall.tabs);

    await page.setViewportSize({ width: 393, height: 700 });
    await settle(page);
    const short = await measure();
    if (process.env.BK_FIT_LOG) console.log(JSON.stringify([tall, short]));
    expect(short.content).toBeGreaterThan(short.shown);
    expect(short.bottom).toBeLessThanOrEqual(short.tabs);
    const last = menu.locator('.bk-menu-item:visible').last();
    await last.focus();
    expect(await last.evaluate(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 4));
    })).toBe(true);
    await screenshot(page, info, 'phone-table-menu-700-end');
});
