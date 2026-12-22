import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, openAccount, openMode, press } from './boxes-and-kitties-e2e-helpers.js';

// 'New game' from the Hall. Setup imports several files deep; on a busy machine or a slow line each level
// used to wait for the one before it, and only after the press, so the screen could take over ten seconds.
// Setup's files are now fetched while the Hall is read, and the press shows the loading boxes at once.

const isScript = url => url.pathname.startsWith('/scripts/boxes-and-kitties/');
const isRoutes = url => url.pathname === '/scripts/boxes-and-kitties/index-routes.js';
// The deepest file of Setup's own import chain.
const isLast = url => url.pathname.endsWith('/shared/actor-art.js');

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`the Hall fetches Setup, so New game waits for no file on ${device}`, async ({ app }) => {
        test.setTimeout(120000);
        const { page } = await openAccount(app, { phone });
        const waiting = new Set();
        page.on('request', request => { if (isScript(new URL(request.url()))) waiting.add(request); });
        for (const done of ['requestfinished', 'requestfailed']) page.on(done, request => waiting.delete(request));
        const fetched = page.waitForResponse(response => isLast(new URL(response.url())), { timeout: 30000 });
        await openMode(page);
        await fetched;
        await expect.poll(() => waiting.size).toBe(0);
        // From here no Setup file can arrive: the press must already have everything it needs.
        const asked = [];
        await page.route(isScript, async route => {
            const { pathname } = new URL(route.request().url());
            // The first press also wakes the tap sound (audio/cues.js and its shared/audio-slots.js), which Setup does not wait for.
            if (!/\/audio\/|\/audio-slots\.js$/.test(pathname)) asked.push(pathname);
            await route.continue();
        });
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        expect(asked).toEqual([]);
    });
}

test('New game shows the loading boxes at once, and a file that never arrives offers Try again', async ({ app }) => {
    test.setTimeout(120000);
    const { page } = await openAccount(app);
    let fail;
    const held = new Promise(resolve => { fail = resolve; });
    let holding = true;
    await page.route(isRoutes, async route => {
        if (!holding) return route.continue();
        await held;
        return route.abort();
    });
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-new-game`), false);
    await expect(page.locator(`${ROOT} .bk-hall`)).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-skeleton`)).toBeVisible();
    holding = false;
    fail();
    const problem = page.locator(`${ROOT} .bk-problem`);
    await expect(problem).toContainText('Boxes & Kitties could not load');
    await press(page, problem.locator('.bk-retry'), false);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
});
