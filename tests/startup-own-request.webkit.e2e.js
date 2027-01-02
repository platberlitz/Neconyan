/* global window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { expectChatOpenedOnce, isReady, reloadWithSlowExtension, tapChatTwice } from './startup-late-extension-helpers.js';

// Safari's engine forgets who asked once a request has waited for anything.
test.use({ browserName: 'webkit' });
test.setTimeout(240000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server, because a person's own extension has to be installed.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

const REQUESTS = {
    'through a slash command': 'await context.executeSlashCommandsWithOptions("/trigger await=true");',
    directly: 'await context.generate("normal", { suppressUserMessage: true });',
};

for (const phone of [true, false]) {
    for (const [how, request] of Object.entries(REQUESTS)) {
        test(`an extension that asks for a reply ${how} while it loads does not wait for itself on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
            const { page, release } = await reloadWithSlowExtension(app, { phone, activeConnection: true });
            const folder = path.join(app.dataRoot, 'default-user', 'extensions', 'late-hook');
            try {
                await tapChatTwice(page, phone);
                await expectChatOpenedOnce(page);
                await expect.poll(() => isReady(page), { timeout: 60000 }).toBe(true);
                // The held request is answered with this file, whose loading ends only after its own reply.
                await fs.writeFile(path.join(folder, 'index.js'), `
                    const context = window.SillyTavern.getContext();
                    window.ownReply = 'asked';
                    ${request}
                    window.ownReply = 'answered';
                `);
            } finally {
                release();
            }
            await expect.poll(() => page.evaluate(() => window.ownReply), { timeout: 60000 }).toBe('answered');
            expect(await page.evaluate(() => window.SillyTavern.getContext().chat.filter(message => !message.is_user).length)).toBe(2);
            await expect(page.locator('#toast-container .toast').filter({ hasText: 'Late Hook' })).toHaveCount(0);
        });
    }
}
