/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';

export const IMAGE_EXTENSION = /\/quick-image-gen\/index\.js/;
export const LATE_HOOK = /\/third-party\/late-hook\/index\.js/;
export const DIALOGUE_COLORS = /\/sillytavern-character-colors\/index\.js/;
export const AGENTS = /\/in-chat-agents\/index\.js/;
export const AGENTS_PANEL = /\/in-chat-agents\/settings\.html/;
export const isReady = page => page.evaluate(() => window.durableFixtureAppReady === true);
export const currentChat = page => page.evaluate(async () => (await import('/script.js')).getCurrentChatId() ?? null);

export async function seedChat(app, account, name) {
    const folder = path.join(app.dataRoot, 'default-user', 'chats', account.avatar.slice(0, -4));
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, `${name}.jsonl`), [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: { tainted: true } },
        { name: 'User', is_user: true, mes: `Exact ${name}` },
        { name: 'Durable Nova', is_user: false, mes: `Saved answer ${name}` },
    ].map(line => JSON.stringify(line)).join('\n'));
}

/** A person's own extension that notes every chat and message its hooks see. */
export async function installLateHook(app) {
    const folder = path.join(app.dataRoot, 'default-user', 'extensions', 'late-hook');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'manifest.json'), JSON.stringify({
        display_name: 'Late Hook', loading_order: 5, requires: [], optional: [], js: 'index.js', author: 'test', version: '1.0.0', generate_interceptor: 'lateHookInterceptor',
    }));
    await fs.writeFile(path.join(folder, 'index.js'), `
        import { eventSource, event_types } from '/script.js';
        const seen = window.lateHook = { opened: [], sent: 0, generated: 0 };
        eventSource.on(event_types.CHAT_CHANGED, id => { seen.opened.push(id); });
        eventSource.on(event_types.MESSAGE_SENT, () => { seen.sent++; });
        window.lateHookInterceptor = () => { seen.generated++; };
    `);
}

/** Reloads Home with one extension still on its way, and returns the page and a way to let it arrive or fail. */
export async function reloadWithSlowExtension(app, { phone, activeConnection = false, extension = LATE_HOOK, holdsStartup = true, configure = () => {} }) {
    const account = await app.account({ phone, activeConnection, seedConversation: false, configureSettings(settings) {
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
        settings.power_user.auto_load_chat = false;
        configure(settings);
    } });
    await seedChat(app, account, 'Early A');
    await seedChat(app, account, 'Early B');
    await installLateHook(app);
    const page = await account.open({ workspace: false });
    let release;
    const arrival = new Promise(resolve => { release = resolve; });
    let held = 0;
    await account.context.route(extension, async route => {
        held++;
        await (await arrival === 'fail' ? route.abort() : route.continue());
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.welcomePanel .recentChat .recentChatOpen').first()).toBeVisible({ timeout: 60000 });
    await expect.poll(() => held).toBeGreaterThan(0);
    // An extension's own set-up, unlike its script, does not delay startup.
    expect(holdsStartup && await isReady(page)).toBe(false);
    // Home has no message box, so the first message can only follow an opened chat.
    await expect(page.locator('#send_textarea')).toBeHidden();
    await page.evaluate(() => {
        window.chatTaps = 0;
        // The startup hold stops a tap at the window, so only taps that are carried out get this far.
        document.addEventListener('click', event => {
            if (event.target.closest('.recentChatOpen')) window.chatTaps++;
        }, true);
    });
    return { page, release, account };
}

export async function tapChatTwice(page, phone) {
    const row = page.locator('.welcomePanel .recentChat').filter({ hasText: 'Early A' }).locator('.recentChatOpen');
    for (let tap = 0; tap < 2; tap++) await (phone ? row.tap() : row.click());
    await expect(page.locator('[data-startup-waiting]')).toHaveCount(1);
    expect(await currentChat(page)).toBeNull();
    expect(await page.evaluate(() => window.chatTaps)).toBe(0);
    expect(await isReady(page)).toBe(false);
}

export async function expectChatOpenedOnce(page) {
    await expect(page.locator('#chat .mes').filter({ hasText: 'Saved answer Early A' })).toBeVisible({ timeout: 90000 });
    expect(await currentChat(page)).toBe('Early A');
    await expect(page.locator('[data-startup-waiting]')).toHaveCount(0);
    expect(await page.evaluate(() => window.chatTaps)).toBe(1);
}

export async function sendNow(page) {
    const composer = page.locator('#send_textarea');
    await composer.fill('Early hello');
    await composer.press('Enter');
}

/** Presses Enter twice in the open chat while an extension is still on its way: the message must stay in the box. */
export async function sendTwice(page) {
    const composer = page.locator('#send_textarea');
    await composer.fill('Early hello');
    await composer.press('Enter');
    await composer.press('Enter');
    await expect(page.locator('#chat .mes[is_user="true"]').filter({ hasText: 'Early hello' })).toHaveCount(0);
    await expect(composer).toHaveValue(/^Early hello\s*$/);
}

/** The saved chat already holds one message from the person. */
export async function expectSentOnce(page) {
    const mine = page.locator('#chat .mes[is_user="true"]');
    await expect(mine.filter({ hasText: 'Early hello' })).toHaveCount(1, { timeout: 90000 });
    await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
    await expect(mine).toHaveCount(2);
}
