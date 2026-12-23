/* global document, window */
import fs from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test, acknowledgeActiveSettings } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const AGENT = 'plot-fixture';
const LABEL_PROMPT = 'You create short, clean chat titles';
const baseline = process.env.PLOT_COMPASS_BASELINE_ROOT;
const GOALS = ['character', 'shortTerm', 'longTerm'];

async function start(app, { phone = false, displayMode = 'panel', trigger = 'manual' } = {}) {
    if (baseline) await app.restart({ checkoutRoot: baseline });
    const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
        saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, connectionProfile: 'durable', trackerCompanionAutoLoopVersion: 4 } };
    } });
    app.provider.mode.reply = body => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant',
        content: JSON.stringify(body.messages || '').includes(LABEL_PROMPT) ? JSON.stringify({ title: 'Moonlit Garden' }) : 'Bring a sealed letter into the scene.' } }] });
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, AGENT, displayMode, trigger }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const template = await (await fetch('/scripts/extensions/in-chat-agents/templates/plot-compass-companion.json')).json();
        await store.saveAgent({ ...template, id: AGENT, sourceTemplateId: template.id, enabled: true, connectionProfile: 'durable',
            settings: { plotCompassObjective: 'Keep a hopeful tone' }, companion: { ...template.companion, trigger, displayMode } });
    }, { avatar: account.avatar, AGENT, displayMode, trigger });
    await acknowledgeActiveSettings(page);
    await page.evaluate(() => {
        window.toastr?.remove();
        document.querySelectorAll('[data-crash-action="dismiss"]').forEach(button => button.click());
    });
    const section = page.locator(`#ica--tracker-panel [data-agent-id="${AGENT}"]`);
    const objective = scope => section.locator(`[data-role="plot-compass-objective"][data-plot-scope="${scope}"]`);
    const goals = scope => section.locator(`[data-role="plot-compass-goals"][data-plot-scope="${scope}"]`);
    const goal = (scope, name) => section.locator(`[data-role="plot-compass-goal"][data-plot-scope="${scope}"][data-plot-goal="${name}"]`);
    const saveButton = section.locator('[data-action="panel-plot-compass-save"]');
    const openPanel = () => page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel());
    if (displayMode === 'panel') {
        await openPanel();
        await expect(objective('chat')).toBeVisible();
    }
    /** Saves with the button and returns the prompt the provider received. */
    const save = async () => {
        const count = app.provider.calls.length;
        await saveButton.click();
        await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(count + 1);
        await expect(saveButton).toBeEnabled();
        return JSON.stringify(app.provider.calls.at(-1).messages);
    };
    const chatId = () => page.evaluate(async () => (await import('/script.js')).getCurrentChatId());
    const openChat = (avatar, name) => page.evaluate(async ({ avatar, name }) => (await import('/script.js')).openSavedCharacterChat(avatar, name), { avatar, name });
    const createCharacter = async name => {
        const response = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: name, first_mes: 'Hello.' } });
        expect(response.ok()).toBe(true);
        const avatar = await response.text();
        await page.evaluate(async () => (await import('/script.js')).getCharacters());
        return avatar;
    };
    const select = avatar => page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
    const newChat = () => page.evaluate(async () => (await import('/script.js')).doNewChat({ deleteCurrentChat: false }));
    return { account, page, section, objective, goals, goal, saveButton, save, openPanel, chatId, openChat, createCharacter, select, newChat };
}

const clearToasts = page => page.evaluate(() => window.toastr?.remove());
const toTop = locator => locator.evaluate(element => element.scrollIntoView({ block: 'start' }));
const shot = (page, name) => page.screenshot({ path: new URL(`../screenshots/${name}.png`, import.meta.url).pathname, scale: 'css' });
const settle = locator => locator.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';
    test(`every level keeps its own optional objectives on ${viewport}`, async ({ app }) => {
        const t = await start(app, { phone });
        const { account, page } = t;
        await fs.mkdir(new URL('../screenshots/', import.meta.url), { recursive: true });
        const panel = page.locator('#ica--tracker-panel');
        await settle(panel);
        for (const scope of ['global', 'character', 'chat']) {
            await expect(t.goals(scope)).not.toHaveAttribute('open');
            await expect(t.goal(scope, 'character')).toBeHidden();
            await expect(t.goals(scope).locator('.fa-chevron-down')).toBeVisible();
            const toggle = await t.goals(scope).locator('summary').boundingBox();
            expect(toggle.height).toBeGreaterThanOrEqual(44);
        }
        await toTop(t.section);
        await shot(page, `plot-compass-goals-${viewport}-folded`);
        // Nothing optional is filled in, so nothing about it is sent.
        const plain = await t.save();
        expect(plain).toContain('[Global objective]\\nKeep a hopeful tone');
        expect(plain).not.toMatch(/: (?:character|short-term|long-term) objectives\]/);

        for (const scope of ['global', 'character', 'chat']) {
            if (phone) await t.goals(scope).locator('summary').tap();
            else await t.goals(scope).locator('summary').click();
            await expect(t.goals(scope)).toHaveAttribute('open');
            for (const name of GOALS) await t.goal(scope, name).fill(`${scope} ${name} wish`);
        }
        await toTop(t.section.locator('.ica--plot-objective-list'));
        await clearToasts(page);
        await settle(panel);
        await shot(page, `plot-compass-goals-${viewport}-unfolded`);
        const geometry = await panel.evaluate(root => ({ scroll: root.scrollWidth, client: root.clientWidth, page: document.documentElement.scrollWidth, view: window.innerWidth }));
        expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
        expect(geometry.page).toBeLessThanOrEqual(geometry.view + 1);
        const prompt = await t.save();
        for (const [scope, label] of [['global', 'Global'], ['character', 'This character card'], ['chat', 'This chat only']]) {
            expect(prompt).toContain(`[${label}: character objectives]\\n${scope} character wish`);
            expect(prompt).toContain(`[${label}: short-term objectives]\\n${scope} shortTerm wish`);
            expect(prompt).toContain(`[${label}: long-term objectives]\\n${scope} longTerm wish`);
        }
        // The chat level has no main objective here: the optional ones are enough.
        expect(prompt).not.toContain('[This chat only objective]');
        // A redraw after the run keeps the section the reader opened.
        await expect(t.goals('chat')).toHaveAttribute('open');

        const firstChat = await t.chatId();
        await page.reload();
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
        await expect.poll(() => page.evaluate(async AGENT => Boolean((await import('/scripts/extensions/in-chat-agents/agent-store.js')).getAgentById(AGENT)), AGENT), { timeout: 30000 }).toBe(true);
        await t.openChat(account.avatar, firstChat);
        await t.openPanel();
        for (const scope of ['global', 'character', 'chat']) {
            await expect(t.goals(scope).locator('.ica--plot-goals-count')).toHaveText('3/3');
            for (const name of GOALS) await expect(t.goal(scope, name)).toHaveValue(`${scope} ${name} wish`);
        }

        // Another chat with this card, then another card, then a group with both.
        await t.newChat();
        await expect(t.goal('chat', 'shortTerm')).toHaveValue('');
        await expect(t.goal('character', 'shortTerm')).toHaveValue('character shortTerm wish');
        const other = await t.createCharacter('Other Director');
        await t.select(other);
        await expect(t.goal('character', 'shortTerm')).toHaveValue('');
        await expect(t.goal('global', 'shortTerm')).toHaveValue('global shortTerm wish');
        const elsewhere = await t.save();
        expect(elsewhere).toContain('global shortTerm wish');
        expect(elsewhere).not.toMatch(/character shortTerm wish|chat shortTerm wish/);
        const group = await account.post('/api/groups/create', { name: 'Plot Group', members: [account.avatar, other], chat_id: 'plot group chat', chats: ['plot group chat'], disabled_members: [] });
        await page.evaluate(async id => {
            await (await import('/script.js')).getCharacters();
            await (await import('/scripts/group-chats.js')).openGroupById(id);
        }, group.id);
        await expect(t.goal('character', 'longTerm')).toHaveValue('');
        await t.goals('character').evaluate(element => { element.open = true; });
        await t.goal('character', 'longTerm').fill('Unite the group');
        await t.objective('chat').fill('Share one campfire');
        await t.saveButton.click();
        await expect.poll(() => page.evaluate(async AGENT => JSON.stringify((await import('/scripts/extensions/in-chat-agents/agent-store.js')).getAgentById(AGENT).settings), AGENT)).toContain('Unite the group');
        await expect(t.saveButton).toBeEnabled({ timeout: 30000 });
        await t.openChat(account.avatar, firstChat);
        await expect(t.objective('chat')).toHaveValue('');
        await expect(t.goal('character', 'longTerm')).toHaveValue('character longTerm wish');
        await expect(t.goal('chat', 'longTerm')).toHaveValue('chat longTerm wish');
        await page.evaluate(async id => (await import('/scripts/group-chats.js')).openGroupById(id), group.id);
        await expect(t.goal('character', 'longTerm')).toHaveValue('Unite the group');
        await expect(t.objective('chat')).toHaveValue('Share one campfire');
        await t.openChat(account.avatar, firstChat);
        await expect(t.goal('chat', 'longTerm')).toHaveValue('chat longTerm wish');

        // The agent editor edits the same fields, including putting one back to empty.
        await t.section.locator('[data-action="panel-edit"]').click();
        const editor = page.locator('#ica--editor');
        await editor.locator('[data-editor-tab="companion"]').click();
        const row = editor.locator('#ica--plot-compass-objective-row');
        await clearToasts(page);
        await toTop(row);
        await expect(row.locator('[data-role="plot-compass-goals"]').first()).not.toHaveAttribute('open');
        await shot(page, `plot-compass-goals-editor-${viewport}-folded`);
        await row.locator('[data-role="plot-compass-goals"][data-plot-scope="chat"] summary').click();
        await row.locator('[data-plot-goal="shortTerm"][data-plot-scope="chat"]').fill('Edited in the editor');
        await row.locator('[data-plot-goal="character"][data-plot-scope="chat"]').fill('');
        await row.locator('[data-role="plot-compass-goals"][data-plot-scope="chat"]').scrollIntoViewIfNeeded();
        await page.evaluate(() => document.activeElement.blur());
        await shot(page, `plot-compass-goals-editor-${viewport}-unfolded`);
        await page.locator('dialog.popup:visible .popup-button-ok').click();
        await expect(editor).toBeHidden();
        await t.openPanel();
        await expect(t.goal('chat', 'shortTerm')).toHaveValue('Edited in the editor');
        await expect(t.goal('chat', 'character')).toHaveValue('');
        await expect(t.goals('chat').locator('.ica--plot-goals-count')).toHaveText('2/3');
    });
}

test('the server sends the optional objectives with an automatic note', async ({ app }) => {
    const t = await start(app, { trigger: 'auto' });
    for (const name of GOALS) {
        await t.goals('chat').evaluate(element => { element.open = true; });
        await t.goal('chat', name).fill(`Server ${name} wish`);
    }
    await t.save();
    const count = app.provider.calls.length;
    const submitted = t.page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await t.page.locator('#send_textarea').fill('I open the door.');
    await startNativeReply(t.page);
    const { jobId } = await (await submitted).json();
    await t.account.settled(jobId);
    await expect.poll(() => app.provider.calls.slice(count).map(call => JSON.stringify(call.messages)).find(text => text.includes('[Plot Compass Objective]\\n')) ?? '', { timeout: 60000 })
        .toContain('[This chat only: long-term objectives]\\nServer longTerm wish');
    const prompt = app.provider.calls.slice(count).map(call => JSON.stringify(call.messages)).find(text => text.includes('[Plot Compass Objective]\\n'));
    expect(prompt).toContain('[This chat only: character objectives]\\nServer character wish');
    expect(prompt).toContain('[This chat only: short-term objectives]\\nServer shortTerm wish');
    expect(prompt).not.toContain('[This chat only objective]');
});

test('a renamed chat keeps its objective', async ({ app }) => {
    const t = await start(app);
    await t.objective('chat').fill('Find the missing letter');
    await t.save();
    const from = await t.chatId();
    await t.page.evaluate(async ({ avatar, from }) => {
        const core = await import('/script.js');
        await core.renameGroupOrCharacterChat({ characterId: core.characters.findIndex(character => character.avatar === avatar), oldFileName: from, newFileName: 'The missing letter', loader: false });
    }, { avatar: t.account.avatar, from });
    expect(await t.chatId()).toBe('The missing letter');
    await expect(t.objective('chat')).toHaveValue('Find the missing letter');
    expect(await t.save()).toContain('[This chat only objective]\\nFind the missing letter');
});

/** Three replies are enough for the chat to be given a title. */
async function nameChatAutomatically({ page, chatId }) {
    await page.evaluate(async () => {
        const { Generate, sendMessageAsUser } = await import('/script.js');
        for (const text of ['One.', 'Two.', 'Three.']) {
            await sendMessageAsUser(text, '');
            await Generate('normal', {});
        }
    });
    await expect.poll(chatId, { timeout: 60000 }).toContain('Moonlit Garden');
}

test('an automatically named chat still has its objective when it is opened again', async ({ app }) => {
    const t = await start(app);
    await t.objective('chat').fill('Find the missing letter');
    await t.save();
    await nameChatAutomatically(t);
    const named = await t.chatId();
    await t.newChat();
    await expect(t.objective('chat')).toHaveValue('');
    await t.openChat(t.account.avatar, named);
    await expect.poll(t.chatId).toBe(named);
    // Saving nothing first matters: the old text stayed on screen after the rename, which hid the loss.
    await expect(t.objective('chat')).toHaveValue('Find the missing letter');
    expect(await t.save()).toContain('[This chat only objective]\\nFind the missing letter');
});

for (const phone of [true, false]) {
    test(`automatic chat naming keeps the saved objective and unsaved typing on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const t = await start(app, { phone });
        await t.objective('chat').fill('Find the missing letter');
        await t.save();
        const original = await t.chatId();
        expect(original).toMatch(/\d{4}-\d{2}-\d{2}/);
        await t.objective('character').fill('A half-written idea');
        await nameChatAutomatically(t);
        await expect(t.objective('chat')).toHaveValue('Find the missing letter');
        await expect(t.objective('character')).toHaveValue('A half-written idea');
        const prompt = await t.save();
        expect(prompt).toContain('Find the missing letter');
        expect(prompt).toContain('A half-written idea');
    });
}

test('a renamed character card keeps its card and chat objectives', async ({ app }) => {
    const t = await start(app);
    await t.objective('character').fill('Reveal the family secret');
    await t.objective('chat').fill('Find the missing letter');
    await t.save();
    await t.page.evaluate(async () => {
        const core = await import('/script.js');
        await core.renameCharacter('Renamed Nova', { silent: true, renameChats: false });
    });
    await expect.poll(() => t.page.evaluate(async () => {
        const core = await import('/script.js');
        return core.characters[core.this_chid]?.avatar;
    })).toBe('Renamed Nova.png');
    await expect(t.objective('character')).toHaveValue('Reveal the family secret');
    await expect(t.objective('chat')).toHaveValue('Find the missing letter');
});

test('a branch starts with the objective of the chat it came from', async ({ app }) => {
    const t = await start(app);
    await t.objective('chat').fill('Find the missing letter');
    await t.save();
    const from = await t.chatId();
    const name = await t.page.evaluate(async () => (await import('/scripts/bookmarks.js')).createBranch(0));
    await t.openChat(t.account.avatar, name);
    expect(await t.chatId()).toBe(name);
    await expect(t.objective('chat')).toHaveValue('Find the missing letter');
    await t.objective('chat').fill('Burn the letter instead');
    await t.save();
    await t.openChat(t.account.avatar, from);
    await expect(t.objective('chat')).toHaveValue('Find the missing letter');
});

test('renaming the open chat keeps text that was never saved', async ({ app }) => {
    const t = await start(app);
    await t.objective('chat').fill('A half-written idea');
    const from = await t.chatId();
    await t.page.evaluate(async ({ avatar, from }) => {
        const core = await import('/script.js');
        await core.renameGroupOrCharacterChat({ characterId: core.characters.findIndex(character => character.avatar === avatar), oldFileName: from, newFileName: 'The missing letter', loader: false });
    }, { avatar: t.account.avatar, from });
    expect(await t.chatId()).toBe('The missing letter');
    await expect(t.objective('chat')).toHaveValue('A half-written idea');
    expect(await t.save()).toContain('[This chat only objective]\\nA half-written idea');
});

for (const phone of [true, false]) {
    test(`unsaved panel text waits for its own chat and card on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const t = await start(app, { phone });
        const first = await t.chatId();
        await t.objective('global').fill('Global draft');
        await t.objective('character').fill('Card draft');
        await t.objective('chat').fill('Chat draft');
        await t.goals('chat').locator('summary').click();
        for (const name of GOALS) await t.goal('chat', name).fill(`${name} draft`);
        const enabled = t.section.locator('[data-role="plot-compass-enabled"][data-plot-scope="chat"]');
        await enabled.uncheck();

        await t.newChat();
        await expect(t.objective('chat')).toHaveValue('');
        for (const name of GOALS) await expect(t.goal('chat', name)).toHaveValue('');
        await expect(enabled).toBeChecked();
        await expect(t.objective('character')).toHaveValue('Card draft');

        await t.select(await t.createCharacter('Other director'));
        await expect(t.objective('global')).toHaveValue('Global draft');
        await expect(t.objective('character')).toHaveValue('');
        await expect(t.objective('chat')).toHaveValue('');
        const elsewhere = await t.save();
        expect(elsewhere).toContain('Global draft');
        expect(elsewhere).not.toMatch(/Card draft|Chat draft|shortTerm draft/);

        await t.openChat(t.account.avatar, first);
        await expect(t.objective('character')).toHaveValue('Card draft');
        await expect(t.objective('chat')).toHaveValue('Chat draft');
        for (const name of GOALS) await expect(t.goal('chat', name)).toHaveValue(`${name} draft`);
        await expect(enabled).not.toBeChecked();
        await enabled.check();
        const own = await t.save();
        for (const text of ['Global draft', 'Card draft', 'Chat draft', ...GOALS.map(name => `${name} draft`)]) expect(own).toContain(text);
    });
}

test('unsaved text in a message card waits for its own chat', async ({ app }) => {
    const t = await start(app, { displayMode: 'card', trigger: 'auto' });
    const { page } = t;
    await page.locator('#send_textarea').fill('I open the door.');
    await startNativeReply(page);
    const card = page.locator(`#chat .ica--companion-card[data-agent-id="${AGENT}"]`);
    const field = card.locator('[data-role="plot-compass-objective"][data-plot-scope="chat"]');
    await expect(card).toHaveCount(1, { timeout: 30000 });
    await expect.poll(() => page.evaluate(async () => !(await import('/script.js')).is_send_press), { timeout: 30000 }).toBe(true);
    const first = await t.chatId();
    await card.evaluate(element => { element.open = true; });
    await field.fill('Card note draft');
    await t.newChat();
    await expect(card).toHaveCount(0);
    await t.openChat(t.account.avatar, first);
    await expect(field).toHaveValue('Card note draft');
});

test('controls still showing the previous chat save to that chat', async ({ app }) => {
    const t = await start(app);
    const { page } = t;
    const first = await t.chatId();
    await t.newChat();
    const second = await t.chatId();
    expect(second).not.toBe(first);
    await t.openChat(t.account.avatar, first);
    await expect(t.section).toBeVisible();
    // The next chat is already chosen while its messages load, but the panel still shows the previous one.
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/api/chats/get', async route => { await held; await route.continue(); });
    await t.objective('chat').fill('Find the missing letter');
    await page.evaluate(async name => {
        const { openCharacterChat } = await import('/script.js');
        window.plotOpening = openCharacterChat(name).then(() => { window.plotOpened = true; });
    }, second);
    await expect.poll(t.chatId).toBe(second);
    await expect(t.objective('chat')).toHaveValue('Find the missing letter');
    const saved = page.waitForResponse(response => response.url().endsWith('/api/in-chat-agents/save'));
    await t.saveButton.click();
    expect((await saved).ok()).toBe(true);
    release();
    await page.waitForFunction(() => window.plotOpened === true);
    await expect(t.objective('chat')).toHaveValue('');
    await t.openChat(t.account.avatar, first);
    await expect(t.objective('chat')).toHaveValue('Find the missing letter');
});

test('an objective already lost to an earlier rename comes back', async ({ app }) => {
    const t = await start(app);
    await t.objective('chat').fill('Find the missing letter');
    await t.save();
    const from = await t.chatId();
    await t.newChat();
    // Renaming on the server alone leaves the objective under the old name, as earlier versions did.
    await t.account.post('/api/chats/rename', { is_group: false, avatar_url: t.account.avatar, original_file: `${from}.jsonl`, renamed_file: 'The missing letter.jsonl',
        chat_id_hash: await t.page.evaluate(async name => (await import('/scripts/macro-primitives.js')).getStringHash(name), from) });
    await t.openChat(t.account.avatar, 'The missing letter');
    expect(await t.chatId()).toBe('The missing letter');
    await expect(t.objective('chat')).toHaveValue('Find the missing letter');
    expect(await t.save()).toContain('Find the missing letter');
});

test('a message card says when its objective could not be saved', async ({ app }) => {
    const t = await start(app, { displayMode: 'card', trigger: 'auto' });
    const { page } = t;
    const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await page.locator('#send_textarea').fill('I open the door.');
    await startNativeReply(page);
    await t.account.settled((await (await submitted).json()).jobId);
    const card = page.locator(`#chat .ica--companion-card[data-agent-id="${AGENT}"]`);
    await card.evaluate(element => { element.open = true; });
    await page.route('**/api/in-chat-agents/save', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The disk is full."}' }));
    await card.locator('[data-role="plot-compass-objective"][data-plot-scope="chat"]').fill('Find the missing letter');
    await card.locator('[data-action="plot-compass-save"]').click();
    await expect(page.locator('#toast-container .toast-error')).toBeVisible();
    await expect(card.locator('[data-role="plot-compass-objective"][data-plot-scope="chat"]')).toHaveValue('Find the missing letter');
});
