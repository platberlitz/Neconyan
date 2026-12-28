/* global document, window */
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { addAgentFromLibrary } from './in-chat-agents-e2e-helpers.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server, because startup updates need real settings saves.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

const EARLIER = JSON.parse(fs.readFileSync(new URL('./fixtures/quest-log-earlier-cards.json', import.meta.url), 'utf8'));

const cardOf = (page, id) => page.evaluate(async id => {
    const { getAgentById } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
    return getAgentById(id).regexScripts.find(script => script.scriptName === 'Replace Quest Log')?.replaceString ?? '';
}, id);

for (const phone of [true, false]) {
    test(`a Quest Log added later takes the chosen theme on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const own = `quest-own-${phone}`;
        const saved = Object.keys(EARLIER).map(name => `quest-${name}-${phone}`);
        const account = await app.account({ phone, seedConversation: false, configureSettings(settings) {
            settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
            settings.extension_settings = { ...settings.extension_settings, 'Neconyan-Regex-Agent-Themes': { theme: 'obsidian-ink' } };
        } });
        // Startup updates run when the bundled library changed since the last visit, so the first visit sees an earlier one.
        await account.context.route(/\/in-chat-agents\/templates\/revision\.json/, route => route.fulfill({ json: { revision: 'an-earlier-release' } }));
        const page = await account.open({ workspace: false });
        await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
        await expect(page.locator('#ica--run-status')).not.toHaveText('Loading your agents...');
        await page.evaluate(async id => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const base = '/scripts/extensions/in-chat-agents/templates/';
            const [template, bundles] = await Promise.all(['quest-log.json', 'regex-bundles.json'].map(file => fetch(base + file).then(response => response.json())));
            await store.saveAgent({ ...template, id, name: 'My Quest Log', regexScripts: [{ ...bundles[template.id][0], replaceString: '<div class="mine">$2</div>' }] });
        }, own);

        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await expect(page.locator('#ica--settings')).toBeVisible({ timeout: 45000 });
        const added = await addAgentFromLibrary(page, 'tpl-quest-log', 'Quest Log');
        await expect.poll(() => cardOf(page, added), { timeout: 15000 }).toContain('data-rat-key="quest"');
        expect(await cardOf(page, own)).toBe('<div class="mine">$2</div>');

        // Agents saved with any earlier card, plain or themed, catch up at the next start.
        await page.evaluate(async ({ earlier, ids }) => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const base = '/scripts/extensions/in-chat-agents/templates/';
            const [template, bundles] = await Promise.all(['quest-log.json', 'regex-bundles.json'].map(file => fetch(base + file).then(response => response.json())));
            for (const [index, card] of Object.values(earlier).entries()) await store.saveAgent({ ...template, id: ids[index], name: ids[index], sourceTemplateId: template.id, regexScripts: [{ ...bundles[template.id][0], ...card }] });
        }, { earlier: EARLIER, ids: saved });
        const themed = await cardOf(page, added);
        await account.context.unroute(/\/in-chat-agents\/templates\/revision\.json/);
        await page.reload();
        await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
        await expect(page.locator('#ica--run-status')).not.toHaveText('Loading your agents...');
        for (const id of saved) await expect.poll(() => cardOf(page, id), { timeout: 15000, message: id }).toBe(themed);
        expect(await cardOf(page, own)).toBe('<div class="mine">$2</div>');
    });
}
