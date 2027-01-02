/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server, because opening and sending need real saved chats.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

const SLOW_EXTENSION = /\/quick-image-gen\/index\.js/;
const isReady = page => page.evaluate(() => window.durableFixtureAppReady === true);
const currentChat = page => page.evaluate(async () => (await import('/script.js')).getCurrentChatId() ?? null);

async function seedChat(app, account, name) {
    const folder = path.join(app.dataRoot, 'default-user', 'chats', account.avatar.slice(0, -4));
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, `${name}.jsonl`), [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: { tainted: true } },
        { name: 'User', is_user: true, mes: `Exact ${name}` },
        { name: 'Durable Nova', is_user: false, mes: `Saved answer ${name}` },
    ].map(line => JSON.stringify(line)).join('\n'));
}

/** Reloads Home with one extension still on its way, and returns the page and a way to let it arrive. */
async function reloadWithSlowExtension(app, { phone, activeConnection = false }) {
    const account = await app.account({ phone, activeConnection, seedConversation: false, configureSettings(settings) {
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
        settings.power_user.auto_load_chat = false;
    } });
    await seedChat(app, account, 'Early A');
    await seedChat(app, account, 'Early B');
    const page = await account.open({ workspace: false });
    let release;
    const arrival = new Promise(resolve => { release = resolve; });
    let held = 0;
    await account.context.route(SLOW_EXTENSION, async route => {
        held++;
        await arrival;
        await route.continue();
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#chat .recentChat .recentChatOpen').first()).toBeVisible({ timeout: 60000 });
    await expect.poll(() => held).toBeGreaterThan(0);
    expect(await isReady(page)).toBe(false);
    return { page, release };
}

const positions = page => page.evaluate(() => [...document.querySelectorAll('#chat .recentChat, .welcomePanel button, #neconyan-workspace-rail button')]
    .map(element => [element, element.getBoundingClientRect()])
    .filter(([, box]) => box.width && box.height)
    .map(([element, box]) => ({ name: element.id || element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40), x: Math.round(box.x), y: Math.round(box.y) })));

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`a chat tapped while extensions start opens once they are ready on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone });
        try {
            const row = page.locator('#chat .recentChat').filter({ hasText: 'Early A' }).locator('.recentChatOpen');
            await (phone ? row.tap() : row.click());
            await expect(page.locator('[data-startup-waiting]')).toHaveCount(1);
            expect(await currentChat(page)).toBeNull();
            expect(await isReady(page)).toBe(false);
        } finally {
            release();
        }
        await expect(page.locator('#chat .mes').filter({ hasText: 'Saved answer Early A' })).toBeVisible({ timeout: 60000 });
        expect(await currentChat(page)).toBe('Early A');
        await expect(page.locator('[data-startup-waiting]')).toHaveCount(0);
        expect(app.navigationErrors).toEqual([]);
    });

    test(`Home stays still when the last extension arrives on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone });
        let before;
        try {
            await page.evaluate(() => document.fonts.ready);
            before = await positions(page);
            expect(before.length).toBeGreaterThan(2);
        } finally {
            release();
        }
        await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
        expect(await positions(page)).toEqual(before);
        expect(app.navigationErrors).toEqual([]);
    });

    test(`a message sent while extensions start goes out once on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
        const mine = page.locator('#chat .mes[is_user="true"]');
        try {
            const composer = page.locator('#send_textarea');
            await composer.fill('Early hello');
            await composer.press('Enter');
            await composer.press('Enter');
            await expect(mine).toHaveCount(0);
            await expect(composer).toHaveValue(/^Early hello\s*$/);
            expect(await isReady(page)).toBe(false);
        } finally {
            release();
        }
        await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
        await expect(mine.filter({ hasText: 'Early hello' })).toHaveCount(1, { timeout: 60000 });
        await expect(mine).toHaveCount(1);
        expect(app.navigationErrors).toEqual([]);
    });
}
