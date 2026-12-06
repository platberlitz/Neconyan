/* global document, getComputedStyle, window */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test, acknowledgeActiveSettings, waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';
import { searchAgentList } from './in-chat-agents-e2e-helpers.js';
import { startNativeReply } from './native-roleplay-helpers.js';

test.setTimeout(300000);

const NOTE = [
    '**Direction:** Keep the heist tense and hopeful.',
    '',
    '**Where we are:** Mira waits by the vault door.',
    '',
    '**Possible developments:**',
    '1. Mira bribes the night guard with a forged pass.',
    '2. The rival crew arrives early and forces a truce.',
    '3. Mira finds a note from her missing brother.',
    '',
    '**Next move:** 2. Let the rival crew burst in while Mira is mid-sentence.',
].join('\n');

async function createChat(account, avatar, fileName, messages = [], metadata = {}) {
    const request = { avatar_url: avatar, file_name: fileName };
    const vacant = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...request, allow_create: true } });
    expect(vacant.ok()).toBe(true);
    const vacancy = JSON.parse(vacant.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { ...request, chat: [{ chat_metadata: metadata }, ...messages],
        roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
    return request;
}

test('excluded Plot Compass and Dice Roller keep their picks and rolls while both prompt paths omit their directives', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false, configureSettings(saved) {
        saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, connectionProfile: 'durable', trackerCompanionAutoLoopVersion: 4 } };
    } });
    const page = await account.open({ workspace: false });
    const plotId = 'plot-exclusion-fixture';
    const diceId = await page.evaluate(async plotId => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const plot = await (await fetch('/scripts/extensions/in-chat-agents/templates/plot-compass-companion.json')).json();
        await store.saveAgent({ ...plot, id: plotId, name: 'Opening Direction', sourceTemplateId: plot.id, enabled: true, version: 2,
            connectionProfile: 'durable', companion: { ...plot.companion, trigger: 'manual', displayMode: 'panel',
                includeInChatHistory: false, feedback: { enabled: false, depth: 2 } } });
        const diceTemplate = await (await fetch('/scripts/extensions/in-chat-agents/templates/dice-roller-companion.json')).json();
        const installedDice = store.getAgents().find(agent => agent.sourceTemplateId === diceTemplate.id || agent.id === diceTemplate.id);
        const dice = installedDice ?? { ...diceTemplate, id: 'dice-exclusion-fixture', sourceTemplateId: diceTemplate.id };
        await store.saveAgent({ ...dice, enabled: true });
        window.NeconyanShell.openTab('left', 'agents');
        window.toastr?.remove();
        return dice.id;
    }, plotId);
    await acknowledgeActiveSettings(page);
    const setExclusion = async (id, name, excluded) => {
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await searchAgentList(page, name, { agentId: id, count: 1 });
        const checkbox = page.locator(`.ica--agent-card[data-agent-id="${id}"]`).getByRole('checkbox', { name: 'Keep this companion out of the chat prompt', exact: true });
        await checkbox.setChecked(excluded);
        await expect.poll(async () => {
            const ids = JSON.parse((await account.post('/api/settings/get')).settings).extension_settings.inChatAgents?.excludedCompanionPromptIds;
            return ids?.includes(id) ?? false;
        }).toBe(excluded);
    };
    const roll = '🎲 Pick the lock - rolled 18 vs 12 (1d20: 18) - SUCCESS';
    const chosen = { number: 1, text: 'Mira bribes the night guard with a forged pass.' };
    const directive = `[User's chosen direction]\n1. ${chosen.text}`;
    const diceDirective = 'Pick the lock: SUCCESS. It succeeds. Show it working cleanly.';
    const reply = 'The guard pockets the pass.';
    const timestamp = new Date('2025-01-01T00:00:00Z').toISOString();
    app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] };
    const assertDirectives = (content, excluded) => {
        if (excluded) {
            expect(content).not.toContain(directive);
            expect(content).not.toContain(diceDirective);
        } else {
            expect(content.split(directive)).toHaveLength(2);
            expect(content.split(diceDirective)).toHaveLength(2);
        }
    };
    for (const phase of ['baseline', 'excluded', 'restored']) {
        const excluded = phase === 'excluded';
        if (phase !== 'baseline') {
            await setExclusion(plotId, 'Opening Direction', excluded);
            await setExclusion(diceId, 'Dice Roller', excluded);
        }
        for (const server of [false, true]) {
            const chatName = `Prompt directives ${phase} ${server ? 'server' : 'browser'}`;
            const request = await createChat(account, account.avatar, chatName, [
                { name: 'You', is_user: true, is_system: false, mes: roll, send_date: timestamp, extra: {} },
                { name: 'Durable Nova', is_user: false, is_system: false, mes: 'The old route is closed.', send_date: timestamp, extra: {} },
            ], { inChatAgentPlotCompassOpeningNotes: { [plotId]: { status: 'done', content: NOTE,
                format: 'markdown', updatedAt: timestamp, plotCompassChoice: chosen } } });
            // Use the first excluded browser request in the same tab, then exercise the saved preference on fresh load.
            if (excluded && server) {
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
                await waitForAgentsFirstStart(page);
            }
            await page.evaluate(async ({ avatar, chatName }) => {
                const core = await import('/script.js');
                window.NeconyanShell.closeAgents();
                await core.getCharacters();
                await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
                if (!await core.openSavedCharacterChat(avatar, chatName)) throw new Error(`${chatName} did not open.`);
                window.toastr?.remove();
                document.querySelectorAll('[data-crash-action="dismiss"]').forEach(button => button.click());
            }, { avatar: account.avatar, chatName });
            await expect(page.locator('#chat .mes_text').filter({ hasText: 'rolled 18 vs 12' })).toBeVisible();
            if (!server || excluded) {
                const inspected = await page.evaluate(async () => {
                    const core = await import('/script.js');
                    let result;
                    const capture = (data, dryRun) => { if (dryRun) result = data.prompt; };
                    core.eventSource.on(core.event_types.GENERATE_AFTER_DATA, capture);
                    try { await core.Generate('regenerate', { skipNativeRoleplay: true }, true); }
                    finally { core.eventSource.removeListener(core.event_types.GENERATE_AFTER_DATA, capture); }
                    return result;
                });
                expect(inspected).toBeDefined();
                assertDirectives(inspected.map(message => message.content).join('\n'), excluded);
            }
            const previousCalls = app.provider.calls.length;
            await acknowledgeActiveSettings(page);
            if (server) {
                const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.ok());
                await startNativeReply(page, 'regenerate');
                await account.settled((await (await submitted).json()).jobId);
            } else {
                await page.evaluate(async () => { void (await import('/script.js')).Generate('regenerate', { skipNativeRoleplay: true }); });
            }
            await expect(page.locator('#chat .mes').last()).toContainText(reply, { timeout: 60000 });
            await expect.poll(() => page.evaluate(async () => !(await import('/script.js')).is_send_press), { timeout: 30000 }).toBe(true);
            const calls = app.provider.calls.slice(previousCalls);
            expect(calls).toHaveLength(1);
            const content = calls[0].messages.map(message => message.content).join('\n');
            assertDirectives(content, excluded);
            expect(content).toContain(roll);
            const saved = await account.post('/api/chats/get', request);
            expect(saved[0].chat_metadata.inChatAgentPlotCompassOpeningNotes[plotId].plotCompassChoice).toEqual(chosen);
            expect(saved[1].mes).toBe(roll);
            if (excluded) {
                const panel = page.locator('#ica--tracker-panel');
                await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel());
                const pick = panel.locator(`[data-agent-id="${plotId}"] .ica--plot-choice`).first();
                await expect(pick).toBeVisible();
                await expect(pick).toHaveAttribute('aria-pressed', 'true');
                await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).closeCompanionPanel());
            }
        }
    }
});

async function settle(locator) {
    await locator.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
}

async function sendReply(page, account, text) {
    const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await page.locator('#send_textarea').fill(text);
    await startNativeReply(page);
    const { jobId } = await (await submitted).json();
    await account.settled(jobId);
    await expect.poll(() => page.evaluate(async () => !(await import('/script.js')).is_send_press), { timeout: 30000 }).toBe(true);
}

for (const phone of [true, false]) {
    test(`Plot Compass directions steer the next reply on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const viewport = phone ? 'phone' : 'desktop';
        const baseline = process.env.PLOT_COMPASS_BASELINE_ROOT;
        if (baseline) await app.restart({ checkoutRoot: baseline });
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
            saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, connectionProfile: 'durable', trackerCompanionAutoLoopVersion: 4 } };
        } });
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: NOTE }, finish_reason: 'stop' }] };
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: {
            ch_name: 'Plot Director', description: 'A character with no greeting.', first_mes: '',
        } });
        expect(created.ok()).toBe(true);
        const avatar = await created.text();
        const chatName = 'Plot Compass choices chat';
        const request = await createChat(account, avatar, chatName);
        const page = await account.open({ workspace: false });
        await page.evaluate(async ({ avatar, chatName }) => {
            const context = window.SillyTavern.getContext();
            await context.getCharacters();
            await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const template = await (await fetch('/scripts/extensions/in-chat-agents/templates/plot-compass-companion.json')).json();
            // An existing v2 install, so the picks reach users without a template update.
            await store.saveAgent({ ...template, id: 'plot-fixture', sourceTemplateId: template.id, enabled: true,
                version: 2, settings: { plotCompassScope: 'global', plotCompassObjective: 'Keep a hopeful tone' },
                connectionProfile: 'durable', companion: { ...template.companion, trigger: 'manual', displayMode: 'panel' } });
            await (await import('/script.js')).openSavedCharacterChat(avatar, chatName);
        }, { avatar, chatName });
        await acknowledgeActiveSettings(page);
        await page.evaluate(() => window.toastr?.remove());
        await page.locator('[data-crash-action="dismiss"]').evaluateAll(buttons => buttons.forEach(button => button.click()));
        await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel());
        const panel = page.locator('#ica--tracker-panel');
        const section = panel.locator('[data-agent-id="plot-fixture"]');
        await section.locator('[data-action="panel-plot-compass-save"]').click();
        await expect(section).toContainText('Mira finds a note from her missing brother.', { timeout: 30000 });
        if (!baseline) {
            const prompt = JSON.stringify(app.provider.calls[0].messages);
            expect(prompt).toContain('[Plot Compass Choices]');
            expect(prompt).toContain('Start **Next move:** with the number of the direction you recommend');
        }
        await page.evaluate(() => window.toastr?.remove());
        await settle(panel);
        const choices = section.locator('.ica--tpanel-agent-body .ica--choice-line');
        await choices.nth(2).scrollIntoViewIfNeeded();
        await fs.mkdir(new URL('../screenshots/', import.meta.url), { recursive: true });
        const shot = name => page.screenshot({ path: new URL(`../screenshots/plot-compass-choices-${name}-${viewport}-${baseline ? 'before' : 'after'}.png`, import.meta.url).pathname, scale: 'css' });
        await shot('panel');
        if (baseline) return;

        // The model's recommendation is marked; nothing is picked yet.
        const picks = section.locator('.ica--tpanel-agent-body .ica--plot-choice');
        await expect(picks).toHaveCount(3);
        for (let index = 0; index < 3; index++) await expect(picks.nth(index)).toHaveAttribute('aria-pressed', 'false');
        await expect(picks.nth(1).locator('.ica--plot-choice-tag')).toHaveText('Suggested');
        await expect(section.locator('.ica--plot-choice-tag')).toHaveCount(1);
        await expect(section.locator('.ica--plot-choice-hint')).toHaveText('Pick a direction for the next reply, or leave it and Plot Compass goes with its suggestion.');
        const geometry = await picks.evaluateAll(buttons => buttons.map(button => {
            const bounds = button.getBoundingClientRect();
            return { height: bounds.height, left: bounds.left, right: bounds.right, viewport: window.innerWidth,
                panel: button.closest('#ica--tracker-panel').getBoundingClientRect().right };
        }));
        for (const bounds of geometry) {
            expect(bounds.height).toBeGreaterThanOrEqual(32);
            expect(bounds.left).toBeGreaterThanOrEqual(0);
            expect(bounds.right).toBeLessThanOrEqual(Math.min(bounds.viewport, bounds.panel) + 1);
        }

        // Picking saves the direction on the note and leaves the message box alone.
        await picks.nth(0).click();
        await expect(picks.nth(0)).toHaveAttribute('aria-pressed', 'true');
        await expect(picks.nth(0).locator('.ica--plot-choice-tag')).toHaveText('Your pick');
        await expect(section.locator('.ica--plot-choice-tag')).toHaveCount(2);
        await expect(picks.nth(1).locator('.ica--plot-choice-tag')).toHaveText('Suggested');
        await expect(section.locator('.ica--plot-choice-hint')).toHaveText('The next reply follows your pick. Select it again to let Plot Compass choose.');
        await expect(panel).toBeVisible();
        await expect(page.locator('#send_textarea')).toHaveValue('');
        await expect.poll(async () => (await account.post('/api/chats/get', request))[0]?.chat_metadata?.inChatAgentPlotCompassOpeningNotes?.['plot-fixture']?.plotCompassChoice,
            { timeout: 30000 }).toEqual({ number: 1, text: 'Mira bribes the night guard with a forged pass.' });
        await settle(panel);
        await picks.nth(0).scrollIntoViewIfNeeded();
        await shot('picked');

        const accentBefore = await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            return { quote: power_user.quote_text_color, underline: power_user.underline_text_color };
        });
        for (const accent of [null, 'Pearl', 'Midnight Ink']) {
            if (accent) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${accent} accent profile"]`).evaluate(button => button.click());
            await settle(panel);
            const ratio = await picks.nth(0).locator('.ica--plot-choice-tag').evaluate(async tag => {
                const { contrastRatio } = await import('/scripts/theme-contrast.js');
                const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
                const context = canvas.getContext('2d');
                const rgb = colour => { context.clearRect(0, 0, 1, 1); context.fillStyle = colour; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); };
                const style = getComputedStyle(tag);
                return contrastRatio(rgb(style.color), rgb(style.backgroundColor));
            });
            expect(ratio, `${accent ?? 'default'} pick tag contrast`).toBeGreaterThanOrEqual(4.5);
        }
        await page.evaluate(({ quote, underline }) => {
            if (quote) document.querySelector('#sb-accent-primary-picker')?.dispatchEvent(new CustomEvent('change', { detail: { rgba: quote } }));
            if (underline) document.querySelector('#sb-accent-secondary-picker')?.dispatchEvent(new CustomEvent('change', { detail: { rgba: underline } }));
        }, accentBefore);

        // The pick reaches the next reply as an instruction.
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'The guard pockets the pass.' }, finish_reason: 'stop' }] };
        await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).closeCompanionPanel());
        await sendReply(page, account, 'I wave the pass.');
        const picked = JSON.stringify(app.provider.calls.at(-1).messages);
        expect(picked).toContain('[User\'s chosen direction]\\n1. Mira bribes the night guard with a forged pass.');
        expect(picked).toContain('Follow their choice.');
        expect(picked).not.toContain('Let the rival crew burst in while Mira is mid-sentence.');

        // Selecting it again hands the choice back to Plot Compass.
        await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel());
        await expect(picks.nth(0)).toHaveAttribute('aria-pressed', 'true');
        await picks.nth(0).click();
        await expect(picks.nth(0)).toHaveAttribute('aria-pressed', 'false');
        await expect(picks.nth(1).locator('.ica--plot-choice-tag')).toHaveText('Suggested');
        await expect.poll(async () => (await account.post('/api/chats/get', request))[0]?.chat_metadata?.inChatAgentPlotCompassOpeningNotes?.['plot-fixture'],
            { timeout: 30000 }).not.toHaveProperty('plotCompassChoice');
        await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).closeCompanionPanel());
        await sendReply(page, account, 'I wait.');
        const unpicked = JSON.stringify(app.provider.calls.at(-1).messages);
        expect(unpicked).toContain('Let the rival crew burst in while Mira is mid-sentence.');
        expect(unpicked).not.toContain('[User\'s chosen direction]');

        // A note on a message, shown as a card, takes picks the same way.
        const cardChat = 'Plot Compass card chat';
        const cardRequest = await createChat(account, avatar, cardChat, [
            { name: 'You', is_user: true, is_system: false, mes: 'I reach the vault.', send_date: Date.now(), extra: {} },
            { name: 'Plot Director', is_user: false, is_system: false, mes: 'The vault hums.', send_date: Date.now(), extra: {
                inChatAgentCompanionResults: { 'plot-fixture': { status: 'done', content: NOTE, format: 'markdown', updatedAt: new Date().toISOString() } },
            } },
        ]);
        await page.evaluate(async ({ avatar, cardChat }) => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const agent = store.getAgentById('plot-fixture');
            await store.saveAgent({ ...agent, companion: { ...agent.companion, displayMode: 'card' } });
            await (await import('/script.js')).openSavedCharacterChat(avatar, cardChat);
            (await import('/scripts/extensions/in-chat-agents/companion/companion-ui.js')).refreshCompanionCards();
        }, { avatar, cardChat });
        const card = page.locator('#chat .ica--companion-card[data-agent-id="plot-fixture"]');
        await card.evaluate(element => { element.open = true; });
        const cardPicks = card.locator('.ica--plot-choice');
        await expect(cardPicks).toHaveCount(3);
        await cardPicks.nth(2).click();
        await expect(cardPicks.nth(2)).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('#send_textarea')).toHaveValue('');
        await expect.poll(async () => (await account.post('/api/chats/get', cardRequest))[2]?.extra?.inChatAgentCompanionResults?.['plot-fixture']?.plotCompassChoice,
            { timeout: 30000 }).toEqual({ number: 3, text: 'Mira finds a note from her missing brother.' });
        await page.evaluate(() => window.toastr?.remove());
        await settle(card);
        await cardPicks.nth(2).scrollIntoViewIfNeeded();
        // The highlight stays clear of the list numbers.
        const overlaps = await cardPicks.evaluateAll(buttons => buttons.map(button => {
            const item = button.closest('li');
            return item ? Math.round(button.getBoundingClientRect().left - item.getBoundingClientRect().left) : 0;
        }));
        for (const offset of overlaps) expect(offset).toBeGreaterThanOrEqual(0);
        await shot('card');
    });

    test(`a picked direction on a kept card reaches browser and server replies on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
            saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, connectionProfile: 'durable', trackerCompanionAutoLoopVersion: 4 } };
        } });
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: {
            ch_name: 'Kept Plot Director', description: 'A character with no greeting.', first_mes: '',
        } });
        expect(created.ok()).toBe(true);
        const avatar = await created.text();
        const page = await account.open({ workspace: false });
        await page.evaluate(async avatar => {
            const context = window.SillyTavern.getContext();
            await context.getCharacters();
            await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const template = await (await fetch('/scripts/extensions/in-chat-agents/templates/plot-compass-companion.json')).json();
            await store.saveAgent({ ...template, id: 'plot-fixture', sourceTemplateId: template.id, enabled: true, version: 2,
                connectionProfile: 'durable', companion: { ...template.companion, trigger: 'manual', displayMode: 'card', includeInChatHistory: true } });
        }, avatar);
        await acknowledgeActiveSettings(page);
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'The guard pockets the pass.' }, finish_reason: 'stop' }] };

        for (const server of [false, true]) {
            const chatName = `Kept Plot Compass ${server ? 'server' : 'browser'}`;
            const request = await createChat(account, avatar, chatName, [
                { name: 'You', is_user: true, is_system: false, mes: 'I reach the vault.', send_date: Date.now(), extra: {} },
                { name: 'Kept Plot Director', is_user: false, is_system: false, mes: 'The vault hums.', send_date: Date.now(), extra: {
                    inChatAgentCompanionResults: { 'plot-fixture': { status: 'done', content: NOTE, format: 'markdown',
                        includeInChatHistory: true, chatHistoryPlacement: 'block', updatedAt: new Date().toISOString() } },
                } },
            ]);
            await page.evaluate(async ({ avatar, chatName }) => {
                if (!await (await import('/script.js')).openSavedCharacterChat(avatar, chatName)) throw new Error(`${chatName} did not open.`);
                (await import('/scripts/extensions/in-chat-agents/companion/companion-ui.js')).refreshCompanionCards();
            }, { avatar, chatName });
            await page.evaluate(() => window.toastr?.remove());
            const card = page.locator('#chat .ica--companion-card[data-agent-id="plot-fixture"]');
            await card.evaluate(element => { element.open = true; });
            const pick = card.locator('.ica--plot-choice').first();
            await pick.click();
            await expect(pick).toHaveAttribute('aria-pressed', 'true');
            await expect.poll(async () => (await account.post('/api/chats/get', request))[2]?.extra?.inChatAgentCompanionResults?.['plot-fixture']?.plotCompassChoice,
                { timeout: 30000 }).toEqual({ number: 1, text: 'Mira bribes the night guard with a forged pass.' });
            const calls = app.provider.calls.length;
            await page.locator('#send_textarea').fill('I wave the pass.');
            if (server) {
                const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
                await startNativeReply(page);
                await account.settled((await (await submitted).json()).jobId);
            } else {
                await page.evaluate(async () => { void (await import('/script.js')).Generate('normal', { skipNativeRoleplay: true }); });
            }
            await expect(page.locator('#chat .mes').last()).toContainText('The guard pockets the pass.', { timeout: 60000 });
            // The reply shows before Generate saves the chat, and the next chat only opens once Generate has finished.
            await expect.poll(() => page.evaluate(async () => !(await import('/script.js')).is_send_press), { timeout: 30000 }).toBe(true);
            expect(app.provider.calls.length).toBeGreaterThan(calls);
            const prompt = JSON.stringify(app.provider.calls.at(-1).messages);
            expect(prompt).toContain('[User\'s chosen direction]\\n1. Mira bribes the night guard with a forged pass.');
            expect(prompt).toContain('The user picked this direction for the next response.');
            expect(prompt).not.toContain('Let the rival crew burst in while Mira is mid-sentence.');
        }
    });
}
