/* global window, getComputedStyle */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, test, waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { searchAgentList, showAllAgents } from './in-chat-agents-e2e-helpers.js';
import { startNativeReply } from './native-roleplay-helpers.js';

const exclusionName = 'Send nothing to the main chat model';
const historyName = 'Send note history';
const promptSummary = 'Sent to the main chat model';

async function saveFixtureChat(account, request, messages) {
    const vacant = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...request, allow_create: true } });
    expect(vacant.ok()).toBe(true);
    const { account: scope, vacancy } = JSON.parse(vacant.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { ...request, chat: [{ chat_metadata: {} }, ...messages],
        roleplay: { account: scope, vacancy, operationKey: randomUUID() } });
}

for (const { phone, surface } of [true, false].flatMap(phone => ['Companion', 'Agents'].map(surface => ({ phone, surface })))) {
    test(`${surface} prompt controls fit and preserve the history shortcuts on ${phone ? 'phone' : 'desktop'}`, async ({ app }, info) => {
        test.setTimeout(120000);
        const inPanel = surface === 'Companion';
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {} });
        if (phone) await installIPhoneSafari(account.context);
        const fixtureAgent = {
            id: 'history-row', name: 'Scene Notes', enabled: true,
            execution: 'companion', category: 'companion', prompt: 'Keep a separate scene note.',
            companion: { displayMode: 'panel', trigger: 'manual', includeAllChatHistory: true },
        };
        await account.post('/api/in-chat-agents/save', fixtureAgent);
        const recordedNote = 'The harbour is quiet.';
        const chatName = 'Prompt disclosure fixture';
        if (inPanel) {
            await account.post('/api/in-chat-agents/save', { ...fixtureAgent, id: 'recorded-history-row', name: 'Harbour Notes' });
            const time = '2025-01-01T00:00:00.000Z';
            await saveFixtureChat(account, { avatar_url: account.avatar, file_name: chatName }, [
                { name: 'Durable Nova', is_user: false, is_system: false, mes: 'I look over the harbour.', send_date: time,
                    extra: { inChatAgentCompanionResults: { 'recorded-history-row': {
                        status: 'done', content: recordedNote, format: 'markdown', updatedAt: time,
                    } } } },
            ]);
        }
        const page = await account.open({ workspace: false });
        const panel = page.locator(inPanel ? '#ica--tracker-panel' : '#ica--settings');
        const openPanel = async () => {
            await expect(panel).toBeAttached({ timeout: 60000 });
            await page.evaluate(async ({ avatar, chatName }) => {
                const core = await import('/script.js');
                await core.getCharacters();
                await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
                if (!await core.openSavedCharacterChat(avatar, chatName)) throw new Error('The disclosure fixture chat did not open.');
                (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel();
            }, { avatar: account.avatar, chatName });
        };
        if (inPanel) {
            await openPanel();
        } else {
            await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
            await expect(panel).toBeVisible({ timeout: 60000 });
            await searchAgentList(page, 'Scene Notes', { agentId: 'history-row', count: 1 });
        }
        await page.evaluate(() => window.toastr?.remove());
        if (phone) await applyIOSOnlyCss(page, { inPlace: true });
        const controls = panel.locator('[data-companion-quick="history-row"]');
        const row = controls.locator('.ica--companion-quick-history').filter({ has: page.locator('[data-quick-keep]') });
        const exclusion = controls.getByRole('checkbox', { name: exclusionName, exact: true });
        const keep = row.getByRole('checkbox', { name: historyName, exact: true });
        const count = row.locator('[data-quick-depth]');
        const depth = row.locator('[data-quick-insert-depth]');
        const disclosure = controls.locator('details[data-quick-prompt-settings]');
        const summary = disclosure.locator(':scope > summary');
        const activate = summary => phone ? summary.tap() : summary.press('Enter');
        const getPreference = async () => JSON.parse((await account.post('/api/settings/get')).settings).extension_settings.inChatAgents?.excludedCompanionPromptIds;
        const readAgents = async () => (await account.post('/api/in-chat-agents/list')).filter(agent => ['history-row', 'recorded-history-row'].includes(agent.id));
        if (inPanel) {
            const recordedSection = panel.locator('section[data-agent-id="recorded-history-row"]');
            const recorded = recordedSection.locator('details[data-quick-prompt-settings]');
            const connections = controls.locator('.ica--companion-quick-links');
            await expect(panel.locator('section[data-agent-id="history-row"] .ica--tpanel-agent-body')).toHaveCount(0);
            await expect(recordedSection.locator('.ica--tpanel-agent-body')).toContainText(recordedNote);
            await expect(summary).toHaveText(promptSummary);
            await expect(summary).toBeVisible();
            await expect(disclosure).toHaveJSProperty('open', false);
            await expect(recorded).toHaveJSProperty('open', false);
            await expect(exclusion).toBeHidden();
            await expect(keep).toBeHidden();
            const original = await readAgents();
            const originalPreference = await getPreference();

            await activate(summary);
            await expect(disclosure).toHaveJSProperty('open', true);
            await expect(connections).toHaveJSProperty('open', false);
            await expect(recorded).toHaveJSProperty('open', false);
            await activate(connections.locator(':scope > summary'));
            await activate(recorded.locator(':scope > summary'));
            await expect(recorded.getByRole('checkbox', { name: exclusionName, exact: true })).toBeVisible();
            await activate(summary);
            await expect(exclusion).toBeHidden();
            await expect(connections).toHaveJSProperty('open', true);
            await expect(recorded).toHaveJSProperty('open', true);
            await activate(recorded.locator(':scope > summary'));
            await activate(connections.locator(':scope > summary'));
            await activate(summary);
            await expect(recorded).toHaveJSProperty('open', false);
            await expect(connections).toHaveJSProperty('open', false);
            expect(await readAgents()).toEqual(original);
            expect(await getPreference()).toEqual(originalPreference);
        } else {
            await expect(disclosure).toHaveCount(0);
        }
        await expect(row).toBeVisible();
        await row.scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath('companion-prompt-controls.png'), scale: 'css' });
        const geometry = await row.evaluate(element => ({
            row: element.getBoundingClientRect().toJSON(),
            labels: [...element.querySelectorAll('label')].map(label => ({
                ...label.getBoundingClientRect().toJSON(),
                text: label.textContent.trim(),
                font: getComputedStyle(label).fontSize,
                input: label.querySelector('input').getBoundingClientRect().toJSON(),
                scrollWidth: label.scrollWidth,
                clientWidth: label.clientWidth,
            })),
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
        }));
        await info.attach('history-row-geometry', { body: JSON.stringify(geometry, null, 2), contentType: 'application/json' });
        expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
        for (const label of geometry.labels) {
            expect(label.left).toBeGreaterThanOrEqual(geometry.row.left);
            expect(label.right).toBeLessThanOrEqual(geometry.row.right + 1);
            expect(label.height).toBeGreaterThanOrEqual(phone ? 44 : 36);
            expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
        }
        const promptLayout = await controls.evaluate(root => {
            const buttons = [...root.querySelectorAll('.ica--companion-quick-history .ica--prompt-help-btn')]
                .filter(el => el.getBoundingClientRect().width > 0)
                .map(el => el.getBoundingClientRect().right);
            const inputs = [...root.querySelectorAll('.ica--companion-quick-depth input.text_pole')]
                .filter(el => el.getBoundingClientRect().width > 0)
                .map(el => {
                    const rect = el.getBoundingClientRect();
                    const style = getComputedStyle(el);
                    return {
                        width: rect.width,
                        height: rect.height,
                        radius: parseFloat(style.borderTopLeftRadius),
                        textAlign: style.textAlign,
                    };
                });
            return { buttons, inputs };
        });
        expect(promptLayout.buttons.length).toBeGreaterThanOrEqual(5);
        expect(Math.max(...promptLayout.buttons) - Math.min(...promptLayout.buttons)).toBeLessThanOrEqual(1.5);
        for (const input of promptLayout.inputs) {
            expect(input.height).toBeGreaterThanOrEqual(30);
            expect(input.height).toBeLessThanOrEqual(36);
            expect(input.width).toBeGreaterThanOrEqual(56);
            expect(input.radius).toBeLessThanOrEqual(8);
            expect(input.textAlign).toBe('center');
        }
        await expect(exclusion).toBeVisible();
        await expect(controls.getByRole('checkbox').first()).toHaveAccessibleName(exclusionName);
        await keep.check();
        await count.fill('12');
        await count.press('Tab');
        await depth.fill('3');
        await depth.press('Tab');
        await expect.poll(async () => {
            const agents = await account.post('/api/in-chat-agents/list');
            const { includeInChatHistory, chatHistoryDepth, chatHistoryInsertDepth } = agents.find(agent => agent.id === 'history-row').companion;
            return { includeInChatHistory, chatHistoryDepth, chatHistoryInsertDepth };
        }).toEqual({ includeInChatHistory: true, chatHistoryDepth: 12, chatHistoryInsertDepth: 3 });
        await expect(keep).toBeChecked();
        await expect(count).toHaveValue('12');
        await expect(depth).toHaveValue('3');
        const saved = await readAgents();
        if (phone) await exclusion.tap();
        else {
            await exclusion.focus();
            await exclusion.press('Space');
        }
        await expect.poll(getPreference).toEqual(['history-row']);
        await expect(keep).toBeDisabled();
        await expect(exclusion).toBeChecked();
        await expect(exclusion).toBeFocused();
        await expect(count).toBeDisabled();
        await expect(depth).toBeDisabled();
        await expect(count).toHaveValue('12');
        await expect(depth).toHaveValue('3');
        expect(await readAgents()).toEqual(saved);
        if (inPanel) {
            await expect(disclosure).toHaveJSProperty('open', true);
            await activate(summary);
            await expect(exclusion).toBeHidden();
            await activate(summary);
            await expect(exclusion).toBeChecked();
            await expect(count).toHaveValue('12');
            await expect(depth).toHaveValue('3');
            expect(await getPreference()).toEqual(['history-row']);
        }
        await exclusion.press('Space');
        await expect.poll(getPreference).toBeUndefined();
        await expect(exclusion).not.toBeChecked();
        await expect(keep).toBeEnabled();
        expect(await readAgents()).toEqual(saved);
        if (inPanel && !phone) {
            await page.reload({ waitUntil: 'domcontentloaded' });
            await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/);
            await waitForAgentsFirstStart(page);
            await openPanel();
            await expect(summary).toBeVisible();
            await expect(disclosure).toHaveJSProperty('open', false);
            await expect(exclusion).toBeHidden();
            expect(await readAgents()).toEqual(saved);
            expect(await getPreference()).toBeUndefined();
        }
    });
}

test('editor and Quick settings save prompt exclusion separately from the agent and old notes', async ({ app }) => {
    test.setTimeout(180000);
    const id = 'prompt-form-notes';
    const name = 'Prompt Form Notes';
    const other = 'another-prompt-form-note';
    const oldNote = 'The bell in the old tower cracked.';
    const account = await app.account({ activeConnection: true, seedConversation: false, configureSettings(saved) {
        saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, trackerCompanionAutoLoopVersion: 4 } };
    } });
    for (const [agentId, agentName] of [[id, name], [other, 'Other Form Notes']]) {
        await account.post('/api/in-chat-agents/save', { id: agentId, name: agentName, enabled: true,
            execution: 'companion', category: 'companion', prompt: 'Record scene details.', companion: {
                trigger: 'manual', displayMode: 'panel', includeInChatHistory: false, includeAllChatHistory: false, chatHistoryDepth: 3,
                feedback: { enabled: true, depth: 2 },
            } });
    }
    const request = { avatar_url: account.avatar, file_name: 'Prompt Form Chat' };
    const stamp = new Date('2025-01-01T00:00:00Z').toISOString();
    const savedNote = { status: 'done', content: oldNote, updatedAt: stamp, agentName: name, includeInChatHistory: true, chatHistoryPlacement: 'source' };
    const selectedExtra = { inChatAgentCompanionResults: { [id]: savedNote } };
    const reply = { name: 'Durable Nova', is_user: false, is_system: false, mes: 'I find a tower.', send_date: stamp,
        extra: selectedExtra, swipe_id: 1, swipes: ['I find a tunnel.', 'I find a tower.'], swipe_info: [
            { send_date: stamp, extra: { inChatAgentCompanionResults: { [id]: { ...savedNote, content: 'Footsteps echo in the tunnel.' } } } },
            { send_date: stamp, extra: selectedExtra },
        ] };
    await saveFixtureChat(account, request, [reply]);
    const page = await account.open({ workspace: false });
    const openChatAndAgents = () => page.evaluate(async ({ avatar, chatName }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        if (!await core.openSavedCharacterChat(avatar, chatName)) throw new Error('The fixture chat did not open.');
        window.NeconyanShell.openTab('left', 'agents');
        window.toastr?.remove();
    }, { avatar: account.avatar, chatName: request.file_name });
    await openChatAndAgents();
    await acknowledgeActiveSettings(page);
    await searchAgentList(page, name, { agentId: id, count: 1 });
    const card = page.locator(`[data-agent-id="${id}"].ica--agent-card`);
    const quick = page.getByRole('dialog', { name: 'Quick settings', exact: true });
    const editor = page.locator('dialog').filter({ has: page.locator('#ica--editor') });
    const exclude = form => form.getByRole('checkbox', { name: exclusionName, exact: true });
    const preference = async () => JSON.parse((await account.post('/api/settings/get')).settings).extension_settings.inChatAgents?.excludedCompanionPromptIds;
    const agentFile = () => fs.readFile(path.join(app.dataRoot, 'default-user', 'InChatAgents', `${id}.json`), 'utf8');
    const noteState = async () => (await account.post('/api/chats/get', request)).slice(1).map(({ extra, swipe_info }) => ({ extra, swipe_info }));
    const initialAgent = await agentFile();
    const initialNotes = await noteState();
    const agentWrites = [];
    page.on('request', outgoing => {
        if (/\/api\/in-chat-agents\/(save|batch)$/.test(outgoing.url())) agentWrites.push(outgoing.url());
    });
    const openQuick = () => card.getByRole('button', { name: 'Quick settings', exact: true }).click();
    const openEditor = async () => {
        await card.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
        await editor.getByRole('tab', { name: 'Companion notes', exact: true }).click();
    };
    const assertIntact = async () => {
        expect(await agentFile()).toBe(initialAgent);
        expect(await noteState()).toEqual(initialNotes);
        expect(agentWrites).toEqual([]);
    };
    for (const [form, open, saveName] of [[quick, openQuick, 'Save changes'], [editor, openEditor, 'Save']]) {
        await open();
        await expect(exclude(form)).not.toBeChecked();
        await form.getByRole('button', { name: saveName, exact: true }).click();
        await expect(form).toBeHidden();
        expect(await preference()).toBeUndefined();
        await assertIntact();

        await open();
        await exclude(form).check();
        await expect(form.getByRole('checkbox', { name: historyName, exact: true })).toBeDisabled();
        await exclude(form).uncheck();
        await form.getByRole('button', { name: saveName, exact: true }).click();
        await expect(form).toBeHidden();
        expect(await preference()).toBeUndefined();
        await assertIntact();
    }

    await openQuick();
    await exclude(quick).check();
    await quick.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(quick).toBeHidden();
    await expect(card.getByRole('checkbox', { name: exclusionName, exact: true })).not.toBeChecked();
    expect(await preference()).toBeUndefined();

    await openEditor();
    const previewContent = page.locator('dialog .ica--prompt-preview pre');
    const preview = () => editor.locator('#ica--editor-companion-preview-feedback').click();
    await preview();
    // The saved note counts as note history, so the separate block has nothing to send.
    await expect(previewContent).toContainText('There are no separate notes to send.');
    await expect(previewContent).not.toContainText(oldNote);
    await expect(page.locator('dialog .ica--prompt-preview .ica--regex-note')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(previewContent).toBeHidden();
    await exclude(editor).check();
    await preview();
    await expect(previewContent).toHaveText('Nothing is sent to the main chat model');
    await page.keyboard.press('Escape');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor).toBeHidden();
    expect(await preference()).toEqual([id]);
    await assertIntact();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/);
    await waitForAgentsFirstStart(page);
    await openChatAndAgents();
    await searchAgentList(page, name, { agentId: id, count: 1 });
    await openEditor();
    await expect(exclude(editor)).toBeChecked();
    await preview();
    await expect(previewContent).toHaveText('Nothing is sent to the main chat model');
    await page.keyboard.press('Escape');
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(editor).toBeHidden();

    await openQuick();
    await expect(exclude(quick)).toBeChecked();
    await exclude(quick).uncheck();
    const rejectSave = route => route.fulfill({ status: 500, json: { error: 'fixture_settings_unavailable' } });
    await page.route('**/api/settings/save', rejectSave);
    await quick.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(quick.getByRole('alert')).toContainText('Could not save');
    await expect(exclude(quick)).not.toBeChecked();
    expect(await preference()).toEqual([id]);
    await assertIntact();
    await page.unroute('**/api/settings/save', rejectSave);
    await quick.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(quick).toBeHidden();
    expect(await preference()).toBeUndefined();
    await assertIntact();
    await openEditor();
    await preview();
    await expect(previewContent).toContainText('There are no separate notes to send.');
    await expect(previewContent).not.toContainText(oldNote);
    await page.keyboard.press('Escape');
    await expect(previewContent).toBeHidden();
    const markAsHistory = included => page.evaluate(async ({ agentId, value }) => {
        const { chat } = await import('/script.js');
        for (const message of chat) {
            for (const extra of [message.extra, message.swipe_info?.[message.swipe_id]?.extra]) {
                const note = extra?.inChatAgentCompanionResults?.[agentId];
                if (note) note.includeInChatHistory = value;
            }
        }
    }, { agentId: id, value: included });
    await markAsHistory(false);
    await preview();
    await expect(previewContent).toContainText(oldNote);
    await expect(page.locator('dialog .ica--prompt-preview .ica--regex-note')).toHaveText('These newest notes go to the main chat model with the next reply.');
    await page.keyboard.press('Escape');
    await expect(previewContent).toBeHidden();
    await markAsHistory(true);
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(editor).toBeHidden();

    await searchAgentList(page, 'Other Form Notes', { agentId: other, count: 1 });
    await page.locator(`.ica--agent-card[data-agent-id="${other}"]`).getByRole('checkbox', { name: exclusionName, exact: true }).check();
    await expect.poll(preference).toEqual([other]);
    await searchAgentList(page, name, { agentId: id, count: 1 });
    await openEditor();
    await editor.getByRole('checkbox', { name: historyName, exact: true }).check();
    await exclude(editor).check();
    await expect(editor.getByRole('checkbox', { name: historyName, exact: true })).toBeDisabled();
    await expect(editor.getByRole('checkbox', { name: historyName, exact: true })).toBeChecked();
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor).toBeHidden();
    expect(await preference()).toEqual(expect.arrayContaining([other, id]));
    expect(JSON.parse(await agentFile()).companion.includeInChatHistory).toBe(true);
    await expect.poll(async () => (await noteState())[0].swipe_info[1].extra.inChatAgentCompanionResults[id]).toMatchObject({
        content: oldNote, includeInChatHistory: true, chatHistoryPlacement: 'latest',
    });
});

test('saved exclusion filters old, hidden-host and selected-swipe history even when Agents is off or unloaded', async ({ app }) => {
    test.setTimeout(240000);
    const account = await app.account({ activeConnection: true, seedConversation: false, configureSettings(saved) {
        saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, connectionProfile: 'durable', trackerCompanionAutoLoopVersion: 4 } };
    } });
    const paused = 'paused-history-fixture';
    const remaining = 'remaining-history-fixture';
    const deleted = 'deleted-history-fixture';
    await account.post('/api/in-chat-agents/save', { id: paused, name: 'Paused History Fixture', enabled: false,
        execution: 'companion', category: 'companion', prompt: 'Record scene details.', companion: {
            trigger: 'manual', displayMode: 'panel', includeInChatHistory: false, feedback: { enabled: false, depth: 3 },
        } });
    let page = await account.open({ workspace: false });
    const reply = 'The gate closes quietly.';
    app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] };
    const timestamp = new Date('2025-01-01T00:00:00Z').toISOString();
    const result = (content, keepInChatHistoryWhenHostHidden = false) => ({ status: 'done', content,
        updatedAt: timestamp, format: 'markdown', agentName: 'Stored note', includeInChatHistory: true,
        includeAllChatHistory: true, chatHistoryPlacement: 'source', keepInChatHistoryWhenHostHidden });
    const old = 'Fixture note from a hidden reply.';
    const selected = 'Fixture note from the selected swipe.';
    const notSelected = 'Fixture note from the unselected swipe.';
    const survivor = 'Fixture note from an eligible owner.';
    const absent = 'Fixture history from a deleted owner.';
    const savedSettings = async () => JSON.parse((await account.post('/api/settings/get')).settings);
    const run = async (label, { excluded, server = false, allowsDeleted = true }) => {
        const request = { avatar_url: account.avatar, file_name: `Saved exclusion ${label}` };
        const turn = (mes, fields = {}) => ({ name: 'Durable Nova', is_user: false, is_system: false, mes, send_date: timestamp, extra: {}, ...fields });
        const selectedExtra = { inChatAgentCompanionResults: { [paused]: result(selected), [remaining]: result(survivor), [deleted]: result(absent) } };
        await saveFixtureChat(account, request, [
            turn('We reach a gate.', { name: 'You', is_user: true }),
            turn('Hidden story text.', { is_system: true, extra: { inChatAgentCompanionResults: { [paused]: result(old, true) } } }),
            turn('We wait for a signal.', { extra: selectedExtra,
                swipe_id: 1, swipes: ['The wrong branch.', 'We wait for a signal.'], swipe_info: [
                    { send_date: timestamp, extra: { inChatAgentCompanionResults: { [paused]: result(notSelected) } } },
                    { send_date: timestamp, extra: selectedExtra },
                ] }),
        ]);
        await page.evaluate(async ({ avatar, chatName }) => {
            const core = await import('/script.js');
            window.NeconyanShell.closeAgents();
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            if (!await core.openSavedCharacterChat(avatar, chatName)) throw new Error(`${chatName} did not open.`);
            window.toastr?.remove();
        }, { avatar: account.avatar, chatName: request.file_name });
        await acknowledgeActiveSettings(page);
        const calls = app.provider.calls.length;
        await page.locator('#send_textarea').fill('I signal for the guard.');
        if (server) {
            const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.ok());
            await startNativeReply(page);
            await account.settled((await (await submitted).json()).jobId);
        } else {
            await page.evaluate(async () => { void (await import('/script.js')).Generate('normal', { skipNativeRoleplay: true }); });
        }
        await expect(page.locator('#chat .mes').last()).toContainText(reply, { timeout: 60000 });
        await expect.poll(() => page.evaluate(async () => !(await import('/script.js')).is_send_press), { timeout: 30000 }).toBe(true);
        const generated = app.provider.calls.slice(calls);
        expect(generated).toHaveLength(1);
        const content = generated[0].messages.map(message => message.content).join('\n');
        expect(content).not.toContain(notSelected);
        expect(content.split(survivor)).toHaveLength(2);
        expect(content.split(absent)).toHaveLength(allowsDeleted ? 2 : 1);
        expect(content.split(selected)).toHaveLength(excluded ? 1 : 2);
        expect(content.split(old)).toHaveLength(excluded ? 1 : 2);
        if (excluded) expect(content).not.toContain('Hidden story text.');
    };
    const quick = page.getByRole('dialog', { name: 'Quick settings', exact: true });
    const toggle = async excluded => {
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await showAllAgents(page);
        await searchAgentList(page, 'Paused History Fixture', { agentId: paused, count: 1 });
        await page.locator(`.ica--agent-card[data-agent-id="${paused}"]`).getByRole('button', { name: 'Quick settings', exact: true }).click();
        await quick.getByRole('checkbox', { name: exclusionName, exact: true }).setChecked(excluded);
        await quick.getByRole('button', { name: 'Save changes', exact: true }).click();
        await expect(quick).toBeHidden();
        expect((await savedSettings()).extension_settings.inChatAgents.excludedCompanionPromptIds).toEqual(excluded ? [paused] : undefined);
    };
    await run('baseline browser', { excluded: false });
    await run('baseline server', { excluded: false, server: true });
    await toggle(true);
    await run('excluded server', { excluded: true, server: true });
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
    await page.locator('#ica--globalEnabled').click();
    await expect(page.locator('#ica--globalEnabled')).toHaveText('Agents Off');
    await run('excluded Agents Off', { excluded: true });
    await toggle(false);
    await run('restored browser', { excluded: false });
    await run('restored server', { excluded: false, server: true });
    await toggle(true);
    await page.close();
    const saved = await savedSettings();
    saved.extension_settings.inChatAgents.excludedCompanionPromptIds.push(deleted);
    saved.extension_settings.disabledExtensions.push('in-chat-agents');
    await account.post('/api/settings/save', saved);
    page = await account.open({ workspace: false });
    await expect(page.locator('#ica--settings')).toHaveCount(0);
    await run('excluded extension unloaded', { excluded: true, allowsDeleted: false });
});
