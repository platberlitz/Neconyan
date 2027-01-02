/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { LATE_HOOK, installLateHook, isReady } from './startup-late-extension-helpers.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server, because a person's own extension has to be installed.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

const message = page => page.locator('.sb-conversation-message[data-message-id="old-reply"]');
const ACTIONS = {
    'a message': {
        route: '/reply/submit',
        async start(page) {
            await page.locator('#sb_conversation_input').fill('Early hello');
            await page.locator('#sb_conversation_send').click();
        },
        read: page => page.evaluate(() => ({
            typed: document.querySelector('#sb_conversation_input').value,
            sent: [...document.querySelectorAll('.sb-conversation-message')].filter(item => item.textContent.includes('Early hello')).length,
        })),
        untouched: { typed: 'Early hello', sent: 0 },
        done: { typed: '', sent: 1 },
    },
    Regenerate: {
        route: '/rewrite/submit',
        async start(page) {
            await message(page).locator('.sb-conversation-more-actions').click();
            await page.locator('[data-sb-conversation-action="regenerate-message"][data-message-id="old-reply"]').click();
        },
        read: async page => {
            const text = await message(page).innerText();
            return { original: text.includes('Original reply.'), replaced: text.includes('New fixture reply.') };
        },
        untouched: { original: true, replaced: false },
        done: { original: false, replaced: true },
    },
};

for (const phone of [true, false]) {
    for (const [name, { route, start, read, untouched, done }] of Object.entries(ACTIONS)) {
        for (const anyway of [false, true]) {
            test(`Conversation keeps ${name} while an extension is still loading and ${anyway ? 'the person goes ahead' : 'then carries it out'} on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
                const account = await app.account({ phone });
                await account.changeStore(store => store.characters[account.threadKey].branches.main.messages.push(
                    { id: 'old-reply', role: 'character', name: 'Durable Nova', mes: 'Original reply.', timestamp: 1700000000001 }));
                app.provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: 'New fixture reply.' } }] });
                await installLateHook(app);
                const page = await account.open({ workspace: false });
                let release;
                const arrival = new Promise(resolve => { release = resolve; });
                await account.context.route(LATE_HOOK, async request => {
                    await arrival;
                    await request.continue();
                });
                const submitted = [];
                page.on('request', request => {
                    if (request.method() === 'POST' && request.url().endsWith(route)) submitted.push(request.url());
                });
                try {
                    await page.goto('/', { waitUntil: 'domcontentloaded' });
                    await expect.poll(() => isReady(page), { timeout: 90000 }).toBe(true);
                    expect(await page.evaluate(() => window.lateHook)).toBeUndefined();
                    await page.evaluate(async avatar => {
                        await (await import('/scripts/neconyan-conversation/chrome.js')).openConversationWorkspaceForAvatar(avatar);
                    }, account.avatar);
                    await expect(message(page)).toBeVisible();
                    await start(page);
                    const notice = page.locator('#toast-container .toast').filter({ hasText: 'Late Hook' });
                    await expect(notice).toBeVisible();
                    await page.waitForTimeout(1000);
                    expect(await read(page)).toEqual(untouched);
                    expect(submitted).toHaveLength(0);
                    if (anyway) {
                        await notice.getByRole('button', { name: /^(Send|Start) anyway$/ }).click();
                        await expect.poll(() => submitted.length).toBe(1);
                    }
                } finally {
                    release();
                }
                await expect.poll(() => page.evaluate(() => Boolean(window.lateHook))).toBe(true);
                await expect.poll(() => submitted.length).toBe(1);
                await expect.poll(() => read(page), { timeout: 60000 }).toEqual(done);
                await page.waitForTimeout(3000);
                expect(submitted).toHaveLength(1);
                expect(app.navigationErrors).toEqual([]);
            });
        }
    }
}
