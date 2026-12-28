import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, openAccount, openStudioTab, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

const BASE = '/api/boxes-and-kitties';

for (const phone of [true, false]) {
    test(`a kamige follows the author's systems and length on ${phone ? 'phone' : 'desktop'}`, async ({ app }, info) => {
        test.setTimeout(120000);
        const { account, page } = await openAccount(app, { phone });
        const request = account.context.request;
        const headers = account.headers;
        const size = phone ? 'phone' : 'desktop';
        await openKamige(page);
        const [begun] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && /\/drafts\/[^/]+\/begin$/.test(new URL(response.url()).pathname)),
            beginStory(page, 'Kneading You', phone),
        ]);
        expect(begun.ok()).toBe(true);
        const { campaignId } = await begun.json();
        expect(campaignId).toBeTruthy();
        const route = `${BASE}/campaigns/${campaignId}`;
        await closeStageCard(page, phone);
        const current = async () => (await (await request.get(route)).json()).state;
        const menu = page.locator(`${ROOT} .bk-menu`);
        const openMenu = () => press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        const checkAbsent = (target, reason) => expect.soft(target, reason).toHaveCount(0, { timeout: 1000 });
        const image = name => screenshot(page, info, `kamige-${name}-${size}`);

        await openMenu();
        await expect(menu.locator('.bk-forfeit')).toBeVisible();
        await image('menu');
        await checkAbsent(menu.locator('.bk-menu-keep-build'), 'an active kamige cannot be kept as a build');
        await expect.soft(menu.locator('.bk-menu-trade'), 'the author turned off trading').toBeHidden({ timeout: 1000 });
        await expect.soft(menu.locator('.bk-menu-opt-in-levels'), 'the author turned off levelling').toBeHidden({ timeout: 1000 });

        await press(page, menu.locator('.bk-menu-models'), phone);
        const models = page.locator('[data-bk-mp-section="story-length"]');
        await expect(models).toBeVisible();
        await expect(models.getByText('Turn length', { exact: true })).toBeVisible();
        await expect(models.getByText('Dialogue depth', { exact: true })).toBeVisible();
        await image('models');
        await checkAbsent(models.locator('[data-bk-field="campaign.length"]'), 'Models & profiles has no novel turn cap');
        await press(page, page.locator('dialog.popup[open] .popup-button-ok'), phone);

        await openMenu();
        await press(page, menu.locator('.bk-studio-open'), phone);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
        await openStudioTab(page, 'notes', phone);
        const studio = page.locator(`${ROOT} .bk-studio-story-host`);
        await expect(studio.getByText('Turn length', { exact: true })).toBeVisible();
        await expect(studio.getByText('Dialogue depth', { exact: true })).toBeVisible();
        await image('studio');
        await checkAbsent(studio.locator('[data-bk-field="campaign.length"]'), 'Table Studio has no novel turn cap');
        await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });

        const capture = await request.post(`${BASE}/builds/from-campaign/${campaignId}`, { headers, data: {} });
        expect(capture.status(), 'older clients are still refused').toBe(409);

        const original = await current();
        const alternative = original.length === 'short' ? 'standard' : 'short';
        const changed = await request.put(`${route}/table`, { headers, data: { seq: original.seq, length: alternative } });
        expect.soft(changed.status(), 'the server refuses a changed cap').toBe(409);
        expect.soft(await current(), 'a rejected cap does not change clocks or version').toMatchObject({
            seq: original.seq, length: original.length, clocks: original.clocks,
        });
        const after = await current();
        const unchanged = await request.put(`${route}/table`, { headers, data: { seq: after.seq, length: after.length } });
        expect(unchanged.status(), 'an unchanged value remains accepted').toBe(200);
        for (const [path, fields] of [['trading', {}], ['opt-in', { kind: 'levels' }]]) {
            const before = await current();
            const result = await request.post(`${route}/${path}`, { headers, data: { seq: before.seq, requestId: `disabled-${path}`, ...fields } });
            expect.soft(result.status(), `the server refuses disabled ${path}`).toBe(409);
            expect.soft((await current()).seq, `disabled ${path} creates no event`).toBe(before.seq);
        }

        await openMenu();
        await press(page, menu.locator('.bk-forfeit'), phone);
        await press(page, page.locator('dialog.popup[open]').last().getByRole('button', { name: 'Give up', exact: true }), phone);
        await press(page, page.locator(`${ROOT} .bk-open-chronicle`), phone);
        const chronicle = page.locator(`${ROOT} .bk-chronicle`);
        await expect(chronicle).toBeVisible({ timeout: 30000 });
        await image('chronicle');
        await checkAbsent(chronicle.locator('.bk-chronicle-keep'), 'a finished kamige cannot be kept as a build');
    });
}
