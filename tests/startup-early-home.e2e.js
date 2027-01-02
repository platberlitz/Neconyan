/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server, because opening and sending need real saved chats.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

const IMAGE_EXTENSION = /\/quick-image-gen\/index\.js/;
const LATE_HOOK = /\/third-party\/late-hook\/index\.js/;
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

/** A person's own extension that notes every chat and message its hooks see. */
async function installLateHook(app) {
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
async function reloadWithSlowExtension(app, { phone, activeConnection = false, extension = LATE_HOOK }) {
    const account = await app.account({ phone, activeConnection, seedConversation: false, configureSettings(settings) {
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
        settings.power_user.auto_load_chat = false;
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
    await expect(page.locator('#chat .recentChat .recentChatOpen').first()).toBeVisible({ timeout: 60000 });
    await expect.poll(() => held).toBeGreaterThan(0);
    expect(await isReady(page)).toBe(false);
    await page.evaluate(() => {
        window.chatTaps = 0;
        // The startup hold stops a tap at the window, so only taps that are carried out get this far.
        document.addEventListener('click', event => {
            if (event.target.closest('.recentChatOpen')) window.chatTaps++;
        }, true);
    });
    return { page, release };
}

async function tapChatTwice(page, phone) {
    const row = page.locator('#chat .recentChat').filter({ hasText: 'Early A' }).locator('.recentChatOpen');
    for (let tap = 0; tap < 2; tap++) await (phone ? row.tap() : row.click());
    await expect(page.locator('[data-startup-waiting]')).toHaveCount(1);
    expect(await currentChat(page)).toBeNull();
    expect(await page.evaluate(() => window.chatTaps)).toBe(0);
    expect(await isReady(page)).toBe(false);
}

async function expectChatOpenedOnce(page) {
    await expect(page.locator('#chat .mes').filter({ hasText: 'Saved answer Early A' })).toBeVisible({ timeout: 90000 });
    expect(await currentChat(page)).toBe('Early A');
    await expect(page.locator('[data-startup-waiting]')).toHaveCount(0);
    expect(await page.evaluate(() => window.chatTaps)).toBe(1);
}

async function sendTwice(page) {
    const composer = page.locator('#send_textarea');
    await composer.fill('Early hello');
    await composer.press('Enter');
    await composer.press('Enter');
    await expect(page.locator('#chat .mes[is_user="true"]')).toHaveCount(0);
    await expect(composer).toHaveValue(/^Early hello\s*$/);
    expect(await isReady(page)).toBe(false);
}

async function expectSentOnce(page) {
    const mine = page.locator('#chat .mes[is_user="true"]');
    await expect(mine.filter({ hasText: 'Early hello' })).toHaveCount(1, { timeout: 90000 });
    await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
    await expect(mine).toHaveCount(1);
}

const positions = page => page.evaluate(() => [...document.querySelectorAll('#chat .recentChat, .welcomePanel button, #neconyan-workspace-rail button')]
    .map(element => [element, element.getBoundingClientRect()])
    .filter(([, box]) => box.width && box.height)
    .map(([element, box]) => ({ name: element.id || element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40), x: Math.round(box.x), y: Math.round(box.y) })));

/** Notes every frame in which something that was on screen has moved or gone. */
const watchForMoves = page => page.evaluate(() => {
    const start = [...document.querySelectorAll('#chat .recentChat, .welcomePanel button, #neconyan-workspace-rail button')]
        .map(element => ({ element, box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width && box.height);
    window.homeMoves = [];
    const check = () => {
        for (const { element, box } of start) {
            const now = element.getBoundingClientRect();
            if (Math.abs(now.x - box.x) > 2 || Math.abs(now.y - box.y) > 2) {
                window.homeMoves.push(element.id || element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40));
            }
        }
        window.requestAnimationFrame(check);
    };
    check();
});

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`a chat tapped twice while extensions start opens once they are ready on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone });
        try {
            await tapChatTwice(page, phone);
        } finally {
            release();
        }
        await expectChatOpenedOnce(page);
        expect(await page.evaluate(() => window.lateHook.opened)).toContain('Early A');
        expect(app.navigationErrors).toEqual([]);
    });

    test(`an early tap waits for an extension that sets itself up after loading on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, extension: IMAGE_EXTENSION });
        try {
            await page.evaluate(async () => {
                const { eventSource, event_types } = await import('/script.js');
                const isBound = () => (eventSource.events[event_types.CHAT_CHANGED] ?? []).some(listener => listener.name === 'handleHostChatChanged');
                window.imageSetup = { delayed: 0, boundEarly: isBound(), boundAtOpen: [] };
                eventSource.on(event_types.CHAT_CHANGED, id => {
                    if (id === 'Early A') window.imageSetup.boundAtOpen.push(isBound());
                });
                // Quick Image Gen counts as active once its script has run, but joins the chat events at the end of its own set-up.
                const ready = window.jQuery.fn.ready;
                window.jQuery.fn.ready = function (callback) {
                    if (!String(callback).includes('initializeQuickImageGen')) return ready.call(this, callback);
                    window.imageSetup.delayed++;
                    window.setTimeout(() => ready.call(this, callback), 4000);
                    return this;
                };
            });
            await tapChatTwice(page, phone);
        } finally {
            release();
        }
        await expectChatOpenedOnce(page);
        const setup = await page.evaluate(() => window.imageSetup);
        expect(setup.delayed).toBe(1);
        expect(setup.boundEarly).toBe(false);
        expect(setup.boundAtOpen.length).toBeGreaterThan(0);
        expect(setup.boundAtOpen).not.toContain(false);
        expect(app.navigationErrors).toEqual([]);
    });

    test(`Home stays still when the last extension arrives on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, extension: IMAGE_EXTENSION });
        let before;
        try {
            await page.evaluate(() => document.fonts.ready);
            before = await positions(page);
            expect(before.length).toBeGreaterThan(2);
            await watchForMoves(page);
        } finally {
            release();
        }
        await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
        expect(await positions(page)).toEqual(before);
        expect(await page.evaluate(() => [...new Set(window.homeMoves)])).toEqual([]);
        expect(app.navigationErrors).toEqual([]);
    });

    test(`a message sent while extensions start goes out once on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
        try {
            await sendTwice(page);
        } finally {
            release();
        }
        await expectSentOnce(page);
        await expect.poll(() => page.evaluate(() => [window.lateHook.sent, window.lateHook.generated])).toEqual([1, 1]);
        expect(app.navigationErrors).toEqual([]);
    });

    for (const outcome of ['fails', 'never answers']) {
        test(`an early tap still opens its chat when an extension ${outcome} on ${device}`, async ({ app }) => {
            const { page, release } = await reloadWithSlowExtension(app, { phone });
            try {
                await tapChatTwice(page, phone);
                if (outcome === 'fails') release('fail');
                await expectChatOpenedOnce(page);
            } finally {
                release('fail');
            }
        });

        test(`an early message still goes out once when an extension ${outcome} on ${device}`, async ({ app }) => {
            const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
            try {
                await sendTwice(page);
                if (outcome === 'fails') release('fail');
                await expectSentOnce(page);
            } finally {
                release('fail');
            }
        });
    }
}
