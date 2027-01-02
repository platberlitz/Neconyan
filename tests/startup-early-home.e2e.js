/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { AGENTS, AGENTS_PANEL, IMAGE_EXTENSION, DIALOGUE_COLORS, isReady, reloadWithSlowExtension, tapChatTwice, expectChatOpenedOnce, sendNow, sendTwice, expectSentOnce } from './startup-late-extension-helpers.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server, because a person's own extension has to be installed.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

const positions = page => page.evaluate(() => [...document.querySelectorAll('.welcomePanel .recentChat, .welcomePanel button, #neconyan-workspace-rail button')]
    .map(element => [element, element.getBoundingClientRect()])
    .filter(([, box]) => box.width && box.height)
    .map(([element, box]) => ({ name: element.id || element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40), x: Math.round(box.x), y: Math.round(box.y) })));

/** Notes every frame in which something that was on screen has moved or gone. */
const watchForMoves = page => page.evaluate(() => {
    const start = [...document.querySelectorAll('.welcomePanel .recentChat, .welcomePanel button, #neconyan-workspace-rail button')]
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

    test(`an early tap does not wait for an extension that is still setting itself up on ${device}`, async ({ app }) => {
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
        expect(setup.boundAtOpen[0]).toBe(false);
        await expect.poll(() => page.evaluate(async () => {
            const { eventSource, event_types } = await import('/script.js');
            return eventSource.events[event_types.CHAT_CHANGED].some(listener => listener.name === 'handleHostChatChanged');
        })).toBe(true);
        expect(app.navigationErrors).toEqual([]);
    });

    test(`Pawthfinder opens once Agents has finished its own set-up on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, extension: AGENTS_PANEL, holdsStartup: false });
        const settings = page.locator('.neconyan-included-tool-content .pf--inline-mount');
        try {
            await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
            await page.locator('#neconyan-workspace-rail [data-neconyan-route="pathfinder"]').dispatchEvent('click');
            await page.waitForTimeout(1000);
            await expect(settings).toHaveCount(0);
            await expect(page.locator('#toast-container').getByText('is not available')).toHaveCount(0);
        } finally {
            release();
        }
        await expect(settings).toBeVisible({ timeout: 30000 });
        await expect(page.locator('#toast-container').getByText('is not available')).toHaveCount(0);
        expect(app.navigationErrors).toEqual([]);
    });

    test(`Pawthfinder waits and offers Retry until Agents arrives on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, extension: AGENTS });
        const tool = page.locator('.neconyan-included-tool-content');
        const retry = tool.getByRole('button', { name: 'Retry', exact: true });
        try {
            await expect.poll(() => isReady(page), { timeout: 90000 }).toBe(true);
            await page.locator('#neconyan-workspace-rail [data-neconyan-route="pathfinder"]').dispatchEvent('click');
            await expect(retry).toBeVisible({ timeout: 15000 });
            await expect(tool.locator('.pf--inline-mount')).toHaveCount(0);
            expect(await page.evaluate(() => typeof window.NeconyanAgents)).toBe('undefined');
        } finally {
            release();
        }
        await expect.poll(() => page.evaluate(() => typeof window.NeconyanAgents)).toBe('object');
        await expect(async () => {
            if (await retry.isVisible()) await (phone ? retry.tap() : retry.click());
            await expect(tool.locator('.pf--inline-mount')).toBeVisible({ timeout: 5000 });
        }).toPass({ timeout: 40000 });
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

    test(`the first message after an early tap reaches an extension that came last on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
        try {
            await tapChatTwice(page, phone);
        } finally {
            release();
        }
        await expectChatOpenedOnce(page);
        await sendNow(page);
        await expectSentOnce(page);
        await expect.poll(() => page.evaluate(() => [window.lateHook.sent, window.lateHook.generated])).toEqual([1, 1]);
        expect(app.navigationErrors).toEqual([]);
    });

    test(`the first message after an early tap carries the Dialogue Colors prompt on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true, extension: DIALOGUE_COLORS, configure(settings) {
            settings.extension_settings['dialogue-colors'] = { ...settings.extension_settings['dialogue-colors'], enabled: true, coloringEngine: 'llm', promptMode: 'inject' };
        } });
        try {
            await tapChatTwice(page, phone);
        } finally {
            release();
        }
        await expectChatOpenedOnce(page);
        await sendNow(page);
        await expectSentOnce(page);
        const replies = () => app.provider.calls.map(call => JSON.stringify(call)).filter(call => call.includes('Early hello'));
        await expect.poll(() => replies().length).toBeGreaterThan(0);
        expect(replies()[0]).toContain('[Dialogue Colors');
        expect(app.navigationErrors).toEqual([]);
    });

    test(`a kept message survives a reload and a failed start on ${device}`, async ({ app }) => {
        const { page, release, account } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
        const composer = page.locator('#send_textarea');
        await tapChatTwice(page, phone);
        await expectChatOpenedOnce(page);
        await sendTwice(page);
        await expect(page.locator('#toast-container')).toContainText('Your message is kept');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('.welcomePanel .recentChat .recentChatOpen').first()).toBeVisible({ timeout: 60000 });
        await expect(composer).toHaveValue(/^Early hello\s*$/);
        expect(await isReady(page)).toBe(false);

        await account.context.route(/\/scripts\/chat-navigation\.js/, route => route.abort());
        release();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('#neconyan-startup-failure')).toBeVisible({ timeout: 60000 });
        await account.context.unroute(/\/scripts\/chat-navigation\.js/);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
        await expect(composer).toHaveValue(/^Early hello\s*$/);
        await expect(page.locator('#chat .mes').filter({ hasText: 'Early hello' })).toHaveCount(0);
    });

    test(`an early tap still opens its chat when an extension fails on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone });
        try {
            await tapChatTwice(page, phone);
        } finally {
            release('fail');
        }
        await expectChatOpenedOnce(page);
    });

    test(`the first message still goes out once when an extension failed on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
        try {
            await tapChatTwice(page, phone);
        } finally {
            release('fail');
        }
        await expectChatOpenedOnce(page);
        await sendNow(page);
        await expectSentOnce(page);
    });

    test(`a tap opens its chat without an extension that is still loading, which then works on ${device}`, async ({ app }) => {
        const { page, release } = await reloadWithSlowExtension(app, { phone });
        try {
            await tapChatTwice(page, phone);
            await expectChatOpenedOnce(page);
            expect(await page.evaluate(() => window.lateHook)).toBeUndefined();
        } finally {
            release();
        }
        await expect.poll(() => page.evaluate(() => window.lateHook?.opened)).toEqual(['Early A']);
        expect(app.navigationErrors).toEqual([]);
    });

    for (const choice of ['waits', 'sends anyway']) {
        test(`a message is kept while an extension is still loading and the person ${choice} on ${device}`, async ({ app }) => {
            const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
            const notice = page.locator('#toast-container .toast').filter({ hasText: 'Late Hook' });
            try {
                await tapChatTwice(page, phone);
                await expectChatOpenedOnce(page);
                await sendTwice(page);
                await expect(notice).toBeVisible({ timeout: 90000 });
                await expect.poll(() => isReady(page)).toBe(true);
                await expect(page.locator('#send_textarea')).toHaveValue(/^Early hello\s*$/);
                await expect(page.locator('#chat .mes[is_user="true"]')).toHaveCount(1);
                if (choice === 'sends anyway') {
                    const button = notice.getByRole('button', { name: 'Send anyway' });
                    await (phone ? button.tap() : button.click());
                    await expectSentOnce(page);
                    expect(await page.evaluate(() => window.lateHook)).toBeUndefined();
                }
            } finally {
                release();
            }
            await expectSentOnce(page);
            // The saved chat holds one reply. The extension's arrival must not stop the new one.
            await expect(page.locator('#chat .mes[is_user="false"]')).toHaveCount(2, { timeout: 60000 });
            await expect(notice).toHaveCount(0);
            const hooks = choice === 'waits' ? [1, 1] : [0, 0];
            await expect.poll(() => page.evaluate(() => window.lateHook && [window.lateHook.sent, window.lateHook.generated])).toEqual(hooks);
            expect(app.navigationErrors).toEqual([]);
        });
    }
    const savedChat = page => page.evaluate(() => JSON.stringify(window.SillyTavern.getContext().chat));
    const replies = page => page.evaluate(() => window.SillyTavern.getContext().chat.filter(message => !message.is_user).map(message => message.swipes?.length ?? 1));
    const press = locator => (phone ? locator.tap() : locator.click());
    const ASK = {
        Regenerate: async page => { await press(page.locator('#options_button')); await press(page.locator('#option_regenerate')); },
        Continue: async page => { await press(page.locator('#options_button')); await press(page.locator('#option_continue')); },
        'A new swipe': page => press(page.locator('#chat .last_mes .swipe_right')),
        '/trigger': page => page.evaluate(() => { void window.SillyTavern.getContext().executeSlashCommandsWithOptions('/trigger await=false'); }),
        '/sysgen': page => page.evaluate(() => { void window.SillyTavern.getContext().executeSlashCommandsWithOptions('/sysgen Describe the weather.'); }),
    };

    for (const [name, ask] of Object.entries(ASK)) {
        for (const choice of name === 'Regenerate' || name === 'A new swipe' ? ['waits', 'starts anyway', 'cancels'] : ['waits']) {
            test(`${name} leaves the chat alone while an extension is still loading and the person ${choice} on ${device}`, async ({ app }) => {
                const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
                const notice = page.locator('#toast-container .toast').filter({ hasText: 'Late Hook' });
                let before;
                try {
                    await tapChatTwice(page, phone);
                    await expectChatOpenedOnce(page);
                    await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
                    await expect(notice).toHaveCount(0);
                    before = await savedChat(page);
                    const calls = app.provider.calls.length;
                    await ask(page);
                    await expect(notice).toContainText('your chat stays as it is');
                    await page.waitForTimeout(1000);
                    expect(await savedChat(page)).toBe(before);
                    expect(app.provider.calls).toHaveLength(calls);
                    if (choice !== 'waits') await press(notice.getByRole('button', { name: choice === 'cancels' ? 'Cancel' : 'Start anyway' }));
                    if (choice === 'starts anyway') {
                        await expect.poll(() => savedChat(page), { timeout: 60000 }).not.toBe(before);
                        await expect.poll(() => page.evaluate(() => document.body.dataset.generating ?? ''), { timeout: 60000 }).not.toBe('true');
                    }
                    await expect(notice).toHaveCount(choice === 'waits' ? 1 : 0);
                } finally {
                    release();
                }
                await expect.poll(() => page.evaluate(() => window.lateHook?.opened)).toEqual(['Early A']);
                if (choice === 'waits') await expect.poll(() => savedChat(page), { timeout: 60000 }).not.toBe(before);
                await page.waitForTimeout(3000);
                await expect(notice).toHaveCount(0);
                expect(await page.evaluate(() => window.lateHook.generated)).toBe(choice === 'waits' ? 1 : 0);
                if (choice === 'cancels') expect(await savedChat(page)).toBe(before);
                else expect(await replies(page)).toEqual(name === 'A new swipe' ? [2] : name.startsWith('/') ? [1, 1] : [1]);
                expect(app.navigationErrors).toEqual([]);
            });
        }
    }
}
