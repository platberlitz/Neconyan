/* global window, document */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { withStoryProviders } from './story-studio-providers.js';
import { openStoryManuscript } from './story-mode-e2e-helpers.js';
import { consentQuestion } from './story-standalone-helpers.js';

const modules = '/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

async function accountClient(page) {
    const client = page.request;
    const headers = { 'X-CSRF-Token': (await (await client.get('/csrf-token')).json()).token };
    const post = async (path, data) => {
        const response = await client.post('/api/' + path, { headers, data });
        expect(response.ok(), await response.text()).toBe(true);
        return response;
    };
    const settings = async () => JSON.parse((await (await post('settings/get', {})).json()).settings);
    return { post, settings };
}

async function openStory(page, avatar, name) {
    await openQuietChatForSmoke(page, { selectCharacter: false, realChatSaves: true });
    await page.evaluate(async ({ avatar, name }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(card => card.avatar === avatar), { switchMenu: false });
        if (core.getCurrentChatId() !== name) await core.openCharacterChat(name);
    }, { avatar, name });
    await openStoryManuscript(page);
}

async function selectRewriteWords(page, desktop) {
    const passage = page.locator('#chat .mes[mesid="3"] .mes_text');
    await passage.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await expect.poll(async () => {
        const result = await passage.evaluate((node, desktop) => {
            const words = 'brass bells';
            const selection = window.getSelection();
            if (selection.toString() === words && node.contains(selection.anchorNode)) {
                return { ready: Boolean(document.querySelector('.sbstory-toolbar')?.getBoundingClientRect().width) };
            }
            const walker = document.createTreeWalker(node, window.NodeFilter.SHOW_TEXT);
            let text = walker.nextNode();
            while (text && !text.data.includes(words)) text = walker.nextNode();
            if (!text) return { ready: false };
            const start = text.data.indexOf(words);
            const end = start + words.length;
            const range = document.createRange();
            if (desktop) {
                range.setStart(text, start);
                range.setEnd(text, start + 1);
                const first = range.getBoundingClientRect();
                range.setStart(text, end - 1);
                range.setEnd(text, end);
                const last = range.getBoundingClientRect();
                return { from: [first.left + first.width * 0.2, first.top + first.height / 2],
                    to: [last.right - last.width * 0.2, last.top + last.height / 2] };
            }
            range.setStart(text, start);
            range.setEnd(text, end);
            selection.removeAllRanges();
            selection.addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
            document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
            return { ready: false };
        }, desktop);
        if (result.from) {
            await page.mouse.move(...result.from);
            await page.mouse.down();
            await page.mouse.move(...result.to, { steps: 12 });
            await page.mouse.up();
        }
        return Boolean(result.ready);
    }, { message: 'The rendered words “brass bells” must open the selection toolbar' }).toBe(true);
}

test('saved Text Selection matches the active quiet prompt after depth zero in plain and instruct modes', async ({ page }) => {
    const { post, settings } = await accountClient(page);
    const original = await settings();
    const id = randomUUID(), name = 'Text selection ' + id;
    const template = { name, enabled: true, wrap: true, names_behavior: 'none', system_sequence: '<sys>',
        system_suffix: '</sys>\n', input_sequence: '<user>', output_sequence: '<assistant>', output_suffix: '</assistant>\n', last_system_sequence: '<quiet>' };
    const avatar = await (await post('characters/create', { ch_name: name, first_mes: 'A harbour.' })).text();
    try {
        await withStoryProviders(async ({ active, bound }) => {
            await post('presets/save', { apiId: 'instruct', name, preset: template });
            const next = structuredClone(original);
            next.main_api = 'textgenerationwebui';
            next.extension_settings.disabledExtensions = (next.extension_settings.disabledExtensions ?? []).filter(entry => entry !== 'connection-manager');
            next.extension_settings.connectionManager = { profiles: [{ id, name, api: 'vllm', mode: 'tc', model: bound.model,
                'api-url': bound.url, instruct: name, 'instruct-state': 'false' }] };
            next.textgenerationwebui_settings = { ...next.textgenerationwebui_settings, type: 'vllm', vllm_model: active.model,
                streaming: false, api_server: active.url, server_urls: { ...next.textgenerationwebui_settings?.server_urls, vllm: active.url } };
            next.max_context = 8192;
            next.power_user.instruct = { ...template, enabled: false };
            next.power_user.context = { ...next.power_user.context, story_string: '{{description}}', chat_start: '' };
            next.power_user.sysprompt = { ...next.power_user.sysprompt, enabled: false };
            await post('settings/save', next);
            const fields = { file_name: name, avatar_url: avatar };
            const vacancy = JSON.parse((await post('chats/get', { ...fields, allow_create: true })).headers()['x-neconyan-roleplay']);
            await post('chats/save', { ...fields, roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() },
                chat: [{ user_name: 'Writer', character_name: name, chat_metadata: { story_mode: { enabled: true } } },
                    { name, mes: 'The lighthouse shone.', is_user: false, extra: {} }] });
            await page.route('**/api/backends/text-completions/generate', route =>
                [active.url, bound.url].includes(route.request().postDataJSON().api_server) ? route.continue() : route.abort());
            await openStory(page, avatar, name);
            for (const enabled of [false, true]) {
                for (const useSaved of [false, true]) {
                    await page.evaluate(async ({ modules, id, enabled, useSaved, template }) => {
                        const api = await import(modules + 'api.js');
                        const core = await import('/script.js');
                        const ctx = api.ctx();
                        Object.assign(ctx.powerUserSettings.instruct, template, { enabled });
                        ctx.extensionSettings.connectionManager.profiles[0]['instruct-state'] = String(enabled);
                        api.updateSettings({ transformsUseFullContext: true, roleBindings: {
                            ...api.getSettings().roleBindings, selection: useSaved ? { connectionProfileId: id } : {} } });
                        await core.saveSettings();
                        await (await import('/scripts/extensions.js')).flushDebouncedMetadataSave();
                        await core.flushPendingChatSavesForNavigation();
                        ctx.setExtensionPrompt('writer_marker', 'Depth-zero-cerulean', 1, 0, false, 0);
                    }, { modules, id, enabled, useSaved, template });
                    await expect.poll(() => page.evaluate(async modules => (await import(modules + 'api.js')).storyRewriteAvailability(), modules)).toMatchObject({ available: true });
                    const reply = await page.evaluate(async modules => {
                        const api = await import(modules + 'api.js');
                        const value = api.ctx().chat[0].mes;
                        const target = api.captureRewriteTarget({ index: 0, value, start: 4, end: 14, surface: 'chat' });
                        return api.transformSelection({ kind: 'custom', instruction: 'Weave coral into the line.', value, start: 4, end: 14, target });
                    }, modules);
                    expect(reply).toContain(useSaved ? 'bound reply' : 'active reply');
                }
                const reference = active.calls.at(-1).prompt;
                const actual = bound.calls.at(-1).prompt;
                const anchor = 'Depth-zero-cerulean';
                expect(reference).toContain('The lighthouse shone.');
                expect(actual).toContain('The lighthouse shone.');
                expect(reference).toContain(anchor);
                expect(actual).toContain(anchor);
                expect(actual.slice(actual.indexOf(anchor))).toBe(reference.slice(reference.indexOf(anchor)));
                expect(actual.split('Weave coral into the line.')).toHaveLength(2);
                const task = actual.slice(actual.indexOf('Weave coral into the line.'));
                expect(actual.slice(actual.indexOf(anchor)).includes('<sys>\n')).toBe(enabled);
                expect(task.includes('</sys>')).toBe(enabled);
                expect(task.includes('<quiet>')).toBe(enabled);
                expect(task.endsWith('Replacement passage:</sys>\n<quiet>\n')).toBe(enabled);
            }
            expect([active.calls.length, bound.calls.length]).toEqual([2, 2]);
            expect(bound.tokenizations).toContain(bound.model);
        });
    } finally {
        await page.close();
        const current = await settings();
        await post('settings/save', { ...original, _version: current._version, _settingsRevision: current._settingsRevision, _conversationOmitted: true });
        await post('presets/delete', { apiId: 'instruct', name });
        await post('characters/delete', { avatar_url: avatar, delete_chats: true });
    }
});

for (const width of [393, 1280]) test.describe(`Selection at ${width}px`, () => {
    test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });

    test('preserves page prompts, quiet-triggered lore, summaries and visible history', async ({ page }) => {
        await withStoryProviders(async ({ active, bound }) => {
            const { post, settings } = await accountClient(page);
            const original = await settings();
            const id = randomUUID();
            const preset = 'Quiet selection ' + id;
            const book = 'Selection lore ' + id;
            const avatar = await (await post('characters/create', { ch_name: 'Selection ' + id, first_mes: 'A harbour.' })).text();
            try {
                await post('presets/save', { apiId: 'openai', name: preset, preset: { temp_openai: 0.71 } });
                await post('worldinfo/edit', { name: book, data: { entries: { 1: { uid: 1, key: ['GullCopperNeedle'], keysecondary: [],
                    content: 'The lantern is jade.', disable: false, constant: false, selective: false, position: 0, order: 100, probability: 100 } } } });
                const next = structuredClone(original);
                next.main_api = 'openai';
                next.oai_settings = { ...next.oai_settings, stream_openai: false, chat_completion_source: 'custom', custom_url: active.url, custom_model: active.model };
                next.extension_settings.connectionManager = { profiles: [{ id, name: 'Selection connection', api: 'custom', mode: 'cc', model: bound.model, 'api-url': bound.url, preset }] };
                next.extension_settings.disabledExtensions = (next.extension_settings.disabledExtensions ?? []).filter(name => name !== 'connection-manager');
                next.extension_settings['Neconyan-Story-Mode'] = { transformsUseFullContext: true };
                await post('settings/save', next);
                const name = 'Rewrite story ' + id;
                const fields = { avatar_url: avatar, file_name: name };
                const vacant = await post('chats/get', { ...fields, allow_create: true });
                const { account, vacancy } = JSON.parse(vacant.headers()['x-neconyan-roleplay']);
                const story = { enabled: true, outline: [{ id: 'opening', kind: 'chapter', title: 'Opening', anchor: 0 }],
                    summaries: [{ id: 'first', title: 'Early', text: 'Summary-copper-456', fromAnchor: 1, toAnchor: 1 }] };
                const prose = ['First-lighthouse-12.', 'Hidden-orchid-34.', 'Middle-horizon-56.', 'Two brass bells.', 'Last-landing-78.'];
                await post('chats/save', { ...fields, roleplay: { account, vacancy, operationKey: randomUUID() },
                    chat: [{ user_name: 'Writer', character_name: 'Narrator', chat_metadata: { story_mode: story, world_info: book } },
                        ...prose.map((mes, index) => ({ mes, name: 'Narrator', is_user: false, is_system: index === 1,
                            extra: index === 1 ? { story_mode: { compacted: true } } : {} }))] });
                await page.route('**/api/backends/chat-completions/generate', route =>
                    [active.url, bound.url].includes(route.request().postDataJSON().custom_url) ? route.continue() : route.abort());
                await openStory(page, avatar, name);
                const rewrite = async useSaved => {
                    await page.evaluate(async ({ modules, useSaved, id, preset }) => {
                        const api = await import(modules + 'api.js');
                        const core = await import('/script.js');
                        const settings = api.getSettings();
                        api.updateSettings({ transformsUseFullContext: true, roleBindings: { ...settings.roleBindings,
                            selection: useSaved ? { connectionProfileId: id, presetName: preset, temperature: 0 } : {} } });
                        await core.saveSettings();
                        api.ctx().setExtensionPrompt('writer_marker', 'Blue-window-compass-741', 1, 0, false, 0);
                        const { flushDebouncedMetadataSave, saveMetadataDebounced } = await import('/scripts/extensions.js');
                        await flushDebouncedMetadataSave();
                        if (useSaved) {
                            const off = api.onStudioRequest(event => {
                                if (event.phase === 'start') { off(); saveMetadataDebounced(); }
                            });
                        }
                    }, { modules, useSaved, id, preset });
                    // Building a prompt schedules a chat save, and a rewrite is refused until that save ends.
                    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).storyRewriteSavePending()), { timeout: 15000 }).toBe(false);
                    await selectRewriteWords(page, width === 1280);
                    const toolbar = page.locator('.sbstory-toolbar');
                    await expect(toolbar).toBeVisible();
                    const button = toolbar.locator('.sbstory-tool', { hasText: /^Custom$/ });
                    await expect(button, await toolbar.textContent()).toBeEnabled();
                    await button.click();
                    await toolbar.locator('.sbstory-instruction').fill('Use the GullCopperNeedle image.');
                    await toolbar.locator('.sbstory-instruction').press('Enter');
                    await expect(page.locator('.sbstory-diff')).toBeVisible({ timeout: 45000 });
                    await expect(page.locator('.sbstory-diff-body')).toContainText(useSaved ? 'bound reply' : 'active reply');
                    await page.locator('.sbstory-diff-cancel').click();
                };
                for (const [useSaved, sink] of [[false, active], [true, bound]]) {
                    await rewrite(useSaved);
                    expect(sink.calls).toHaveLength(1);
                    const payload = sink.calls[0];
                    const text = payload.messages.map(item => item.content).join('\n');
                    for (const marker of [prose[0], prose[2], prose[4], 'Blue-window-compass-741', 'Summary-copper-456', 'The lantern is jade.']) expect(text).toContain(marker);
                    expect(text.match(/Summary-copper-456/g)).toHaveLength(1);
                    expect(text.match(/Blue-window-compass-741/g)).toHaveLength(1);
                    expect(text).not.toContain(prose[1]);
                    expect(text.indexOf('Blue-window-compass-741')).toBeGreaterThan(text.indexOf(prose[4]));
                }
                expect(bound.calls[0].temperature).toBe(0);
                await page.evaluate(async modules => {
                    const api = await import(modules + 'api.js');
                    api.ctx().setExtensionPrompt('writer_scan', 'Unrepresentable scan', 1, 0, true, 0);
                    const { openPassageRefine } = await import(modules + 'variations.js');
                    openPassageRefine(3);
                }, modules);
                await expect(page.locator('.sbstory-refine-status')).toContainText('World Info scan');
                await expect(page.locator('.sbstory-refine-status')).toContainText('turn off story chat context');
                await expect(page.locator('.sbstory-refine-run')).toBeDisabled();
                const missing = await page.evaluate(async modules => {
                    const api = await import(modules + 'api.js');
                    const core = await import('/script.js');
                    const manager = api.ctx().extensionSettings.connectionManager;
                    const profiles = manager.profiles;
                    const status = api.ctx().onlineStatus;
                    try {
                        manager.profiles = [];
                        const connected = api.storyRewriteAvailability();
                        core.setOnlineStatus('no_connection');
                        return { connected, disconnected: api.storyRewriteAvailability() };
                    } finally {
                        manager.profiles = profiles;
                        core.setOnlineStatus(status);
                    }
                }, modules);
                // The connection in use can stand in, once the writer agrees. With none there is nothing to ask about.
                expect(missing.connected).toEqual({ available: true, reason: '' });
                expect(missing.disconnected).toEqual({ available: false, reason: 'The saved connection no longer exists. Pick another in Role Routing.' });
                const sentBefore = active.calls.length + bound.calls.length;
                await page.evaluate(async modules => {
                    const api = await import(modules + 'api.js');
                    const manager = api.ctx().extensionSettings.connectionManager;
                    const profiles = manager.profiles;
                    manager.profiles = [];
                    api.ctx().setExtensionPrompt('writer_scan', '', 1, 0);
                    const value = api.ctx().chat[3].mes;
                    const target = api.captureRewriteTarget({ index: 3, value, start: 0, end: value.length, surface: 'chat' });
                    window.missingConnectionRewrite = api.transformSelection({ kind: 'expand', value, start: 0, end: value.length, target })
                        .then(() => 'Unexpected reply', error => error.message)
                        .finally(() => { manager.profiles = profiles; });
                }, modules);
                const question = consentQuestion(page);
                await expect(question).toContainText('a saved connection that no longer exists');
                await question.locator('.popup-button-cancel').click();
                expect(await page.evaluate(() => window.missingConnectionRewrite)).toContain('Nothing was sent.');
                expect(active.calls.length + bound.calls.length).toBe(sentBefore);
                const pending = await page.evaluate(async modules => {
                    const api = await import(modules + 'api.js');
                    const core = await import('/script.js');
                    api.ctx().setExtensionPrompt('writer_scan', '', 1, 0);
                    const prose = core.chat[0];
                    prose.swipes = [prose.mes, 'New neighbour awaiting save.'];
                    prose.swipe_id = 1;
                    prose.mes = prose.swipes[1];
                    core.saveChatDebounced();
                    const value = core.chat[3].mes;
                    const target = api.captureRewriteTarget({ index: 3, value, start: 0, end: value.length, surface: 'chat' });
                    const reason = api.storyRewriteAvailability(target);
                    await core.flushPendingChatSavesForNavigation();
                    return reason;
                }, modules);
                expect(pending.available).toBe(false);
                expect(pending.reason).toContain('finish saving');
                const stale = await page.evaluate(async ({ modules, url }) => {
                    const api = await import(modules + 'api.js');
                    const core = await import('/script.js');
                    const context = api.ctx();
                    const settings = api.getSettings();
                    const original = context.chatCompletionSettings.custom_url;
                    const value = context.chat[3].mes;
                    const target = api.captureRewriteTarget({ index: 3, value, start: 0, end: value.length, surface: 'chat' });
                    const outcomes = [];
                    context.setExtensionPrompt('writer_scan', '', 1, 0);
                    for (const full of [false, true]) {
                        api.updateSettings({ transformsUseFullContext: full, roleBindings: { ...settings.roleBindings, selection: {} } });
                        await core.saveSettings();
                        let seen = false;
                        const change = () => { seen = true; context.chatCompletionSettings.custom_url = url; };
                        core.eventSource.once(core.event_types.CHAT_COMPLETION_SETTINGS_READY, change);
                        try {
                            await api.transformSelection({ kind: 'expand', value, start: 0, end: value.length, target });
                            outcomes.push('Unexpected reply');
                        } catch (error) { outcomes.push(error.message); }
                        finally {
                            core.eventSource.removeListener(core.event_types.CHAT_COMPLETION_SETTINGS_READY, change);
                            context.chatCompletionSettings.custom_url = original;
                        }
                        if (!seen) throw new Error('The rewrite never reached final chat completion settings.');
                    }
                    return outcomes;
                }, { modules, url: bound.url });
                expect(stale).toEqual(Array(2).fill('The active connection changed. Review the rewrite settings.'));
                const firstBoundary = await page.evaluate(async modules => {
                    const api = await import(modules + 'api.js');
                    const ctx = api.ctx();
                    const provider = ctx.chatCompletionSettings;
                    const previous = { chat_completion_source: provider.chat_completion_source, azure_deployment_name: provider.azure_deployment_name };
                    const value = ctx.chat[3].mes;
                    const target = api.captureRewriteTarget({ index: 3, value, start: 0, end: 3, surface: 'chat' });
                    const unsubscribe = api.onStudioRequest(event => {
                        if (event.phase === 'start') provider.azure_deployment_name = 'second';
                    });
                    try {
                        Object.assign(provider, { chat_completion_source: 'azure_openai', azure_deployment_name: 'first' });
                        return await api.transformSelection({ kind: 'expand', value, start: 0, end: 3, target });
                    } catch (error) { return error.message; }
                    finally { unsubscribe(); Object.assign(provider, previous); }
                }, modules);
                expect(firstBoundary).toBe('The active connection changed. Review the rewrite settings.');
                const visibility = await page.evaluate(async modules => {
                    const api = await import(modules + 'api.js');
                    const compaction = await import(modules + 'compaction.js');
                    const { hideChatMessageRange } = await import('/scripts/chats.js');
                    await hideChatMessageRange(1, 1, true);
                    const blocked = api.storyRewriteAvailability();
                    await compaction.uncompactChapter('opening');
                    return { blocked, restored: api.storyRewriteAvailability() };
                }, modules);
                expect(visibility.blocked.available).toBe(false);
                expect(visibility.blocked.reason).toContain('Use Show passages');
                expect(visibility.restored.available).toBe(true);
                expect([active.calls.length, bound.calls.length]).toEqual([1, 1]);
            } finally {
                await page.close();
                const current = await settings();
                await post('settings/save', { ...original, _version: current._version, _settingsRevision: current._settingsRevision, _conversationOmitted: true });
                await post('presets/delete', { apiId: 'openai', name: preset });
                await post('worldinfo/delete', { name: book });
                await post('characters/delete', { avatar_url: avatar, delete_chats: true });
            }
        });
    });
});
