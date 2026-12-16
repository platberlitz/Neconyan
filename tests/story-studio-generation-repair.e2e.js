/* global window */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { test as disposableTest, waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';
import { withStoryProviders } from './story-studio-providers.js';

// A shared account can send background Conversation summaries to the active
// provider. Keep one short Conversation here so opening a saved greeting still
// exercises the same path, without inheriting other tests' messages.
const test = disposableTest.extend({
    page: async ({ app }, use) => {
        const account = await app.account();
        await use(await account.context.newPage());
    },
});
test.setTimeout(120000);

async function openStudio(page, providers, { native = false, wholePassage = false } = {}) {
    const { active, bound } = providers;
    const client = page.request;
    const csrf = await (await client.get('/csrf-token')).json();
    const headers = { 'X-CSRF-Token': csrf.token };
    const post = async (path, data) => {
        const response = await client.post(path, { headers, data });
        expect(response.ok(), await response.text()).toBe(true);
        return response;
    };
    const envelope = async () => (await post('/api/settings/get', {})).json();
    const initial = await envelope();
    const settings = JSON.parse(initial.settings);
    const cards = [];
    // The native active generator requires the server's settings acknowledgement.
    for (const provider of [active, bound]) {
        expect(initial.openai_setting_names ?? []).not.toContain(provider.preset);
        await post('/api/presets/save', { apiId: 'openai', name: provider.preset,
            preset: { temp_openai: provider === bound ? 0.38 : 0.61 } });
    }
    settings.main_api = 'openai';
    settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'custom', stream_openai: false, temp_openai: 0.61,
        custom_url: active.url, custom_model: active.model, preset_settings_openai: active.preset };
    settings.extension_settings.connectionManager = { profiles: [{ id: 'studio-bound', name: 'Studio bound',
        api: 'custom', mode: 'cc', model: bound.model, 'api-url': bound.url, preset: bound.preset }] };
    settings.extension_settings.disabledExtensions = (settings.extension_settings.disabledExtensions ?? []).filter(id => id !== 'connection-manager');
    settings.extension_settings['Neconyan-Story-Mode'] = { roleBindings: { librarian: {
        connectionProfileId: 'studio-bound', presetName: bound.preset, temperature: 0.38,
    } } };
    await post('/api/settings/save', settings);
    // Only the two loopback destinations may receive model requests from this fixture.
    await page.route('**/api/backends/chat-completions/generate', async route => {
        const body = route.request().postDataJSON();
        if (![active.url, bound.url].includes(body.custom_url)) return route.abort();
        await route.continue();
    });
    const filename = 'Studio repair draft';
    if (native) {
        for (const label of ['A', 'B']) {
            const name = 'Studio repair ' + label + ' ' + randomUUID();
            const avatar = await (await post('/api/characters/create', { ch_name: name, first_mes: 'A lantern.' })).text();
            cards.push(avatar);
            const fields = { avatar_url: avatar, file_name: filename };
            const probe = await post('/api/chats/get', { ...fields, allow_create: true });
            const vacancy = JSON.parse(probe.headers()['x-neconyan-roleplay']);
            await post('/api/chats/save', { ...fields, chat: [
                { user_name: 'Writer', character_name: name, chat_metadata: { story_mode: { enabled: true } } },
                { name, is_user: false, mes: label + ' harbour.', extra: {} },
                ...(wholePassage && label === 'A' ? [
                    { name: 'Writer', is_user: true, mes: 'The tide rose at dawn.', extra: {} },
                    { name, is_user: false, mes: 'A brass bell.', swipe_id: 1,
                        swipes: ['A lamp.', 'A brass bell.', 'A red sail.'],
                        swipe_info: ['lamp', 'bell', 'sail'].map(note => ({ extra: { note } })), extra: { note: 'bell' } },
                ] : []),
            ], roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
        }
    }
    await page.route('**/api/roleplay/workflow/submit', route => {
        const body = route.request().postDataJSON();
        if (native && cards.includes(body.source?.locator?.avatar)) return route.continue();
        return route.fulfill({ status: 400, json: { error: 'Synthetic refusal' } });
    });
    await openQuietChatForSmoke(page, { url: '/', selectCharacter: !native });
    await waitForAgentsFirstStart(page);
    if (native) {
        await page.unroute('**/api/chats/save');
        await openSavedStudioChat(page, cards[0], filename);
    }
    await page.evaluate(async native => {
        const root = '/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
        const api = await import(root + 'api.js');
        const compaction = await import(root + 'compaction.js');
        const core = await import(root + 'core.js');
        window.studioFixture = { api, compaction, core };
        if (native) return;
        const context = api.ctx();
        context.chatMetadata.story_mode = { enabled: true, outline: [
            { id: 'one', kind: 'chapter', anchor: 0, title: 'Early' }, { id: 'two', kind: 'chapter', anchor: 1, title: 'Later' },
        ] };
        const template = { is_user: false, is_system: false, extra: {}, name: 'Writer' };
        context.chat.splice(0, context.chat.length, { ...template, mes: 'Early harbour.' }, { ...template, mes: 'Later lantern.' });
        await context.printMessages();
    }, native);
    await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
    await expect.poll(() => page.evaluate(async () => {
        const core = await import('/script.js');
        try {
            await core.saveSettings();
            return Boolean(core.getActiveGenerationAcknowledgement());
        } catch { return false; }
    })).toBe(true);
    return { cards, filename, post, envelope, read: async avatar => (await post('/api/chats/get', { avatar_url: avatar, file_name: filename })).json() };
}

async function openSavedStudioChat(page, avatar, name) {
    await page.evaluate(async ({ avatar, name }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(card => card.avatar === avatar), { switchMenu: false });
        if (core.getCurrentChatId() !== name) await core.openCharacterChat(name);
    }, { avatar, name });
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chatId)).toBe(name);
}

test('active and bound Selection requests reach distinct providers and late loss preserves the passage', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        await openStudio(page, providers);
        await page.evaluate(async () => {
            const { api } = window.studioFixture;
            api.updateSettings({ promptConfig: {
                roleOverrides: { selection: { system: 'Use harbour diction.' } },
                customBlocks: [{ id: 'z', roles: ['selection'], content: 'First instruction.' },
                    { id: 'a', roles: ['selection'], content: 'Second instruction.' }],
            } });
            const settings = api.getSettings();
            const route = settings.roleBindings.librarian;
            const transform = () => api.transformSelection({ kind: 'expand', value: 'Private selection.', start: 0, end: 18 });
            api.updateSettings({ roleBindings: { ...settings.roleBindings, selection: { temperature: 0.61 } } });
            await transform();
            api.updateSettings({ roleBindings: { ...settings.roleBindings, selection: route } });
            await transform();
        });
        for (const [provider, temperature] of [[active, 0.61], [bound, 0.38]]) {
            expect(provider.calls).toHaveLength(1);
            expect(provider.calls[0]).toMatchObject({ model: provider.model, temperature });
            const prompt = JSON.stringify(provider.calls[0].messages);
            expect(prompt).toContain('Private selection.');
            expect(prompt).toContain('Use harbour diction.');
            expect(prompt.indexOf('First instruction.')).toBeGreaterThan(-1);
            expect(prompt.indexOf('Second instruction.')).toBeGreaterThan(prompt.indexOf('First instruction.'));
        }
        const result = await page.evaluate(async () => {
            const { api } = window.studioFixture;
            const owner = api.ctx();
            const before = JSON.stringify(owner.chat);
            const stop = api.onStudioRequest(entry => {
                if (entry.phase === 'start') owner.extensionSettings.disabledExtensions.push('connection-manager');
            });
            try {
                await api.transformSelection({ kind: 'expand', value: 'Withhold this passage.', start: 0, end: 22 });
                return false;
            } catch {
                return JSON.stringify(owner.chat) === before;
            } finally { stop(); }
        });
        expect(result).toBe(true);
        expect([active.calls.length, bound.calls.length]).toEqual([1, 1]);
    });
});

test('foreground Continue preempts automatic compaction', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        let release;
        const held = new Promise(resolve => { release = resolve; });
        bound.reply = async () => { await held; return 'Superseded summary.'; };
        try {
            await openStudio(page, providers);
            await page.evaluate(() => {
                const { api, compaction } = window.studioFixture;
                api.ctx().chatMetadata.story_mode.contextBudget = { mode: 'passages', limit: 4, autoCompactChapters: true,
                    deferredStep: { kind: 'summarize', chapterId: 'one' } };
                window.studioFixture.background = compaction.runDeferredStep();
            });
            await expect.poll(() => bound.calls.length).toBe(1);
            await expect(page.locator('#sbstory-continue')).toBeEnabled();
            // Exercise the toolbar, the real Story lock and the active generator.
            await page.locator('#sbstory-continue').click();
            await expect.poll(() => active.calls.length).toBe(1);
            await page.evaluate(async () => {
                const { invalidateSource } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js');
                invalidateSource();
            });
            release();
            const state = await page.evaluate(async () => {
                const { api, compaction, background } = window.studioFixture;
                return { completed: await background, summaries: compaction.getSummaries(), hidden: api.ctx().chat[0].is_system };
            });
            expect(state).toEqual({ completed: false, summaries: [], hidden: false });
            expect(bound.calls).toHaveLength(1);
        } finally { release(); }
    });
});

test('a bound native passage survives refused Retry and Story prompts stay out of Roleplay', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        const fixture = await openStudio(page, providers, { native: true });
        bound.reply = () => ' The bell rang at the pier.';
        const result = await page.evaluate(async () => {
            const { api } = window.studioFixture;
            const existing = api.getSettings().roleBindings;
            api.updateSettings({ roleBindings: { ...existing, continuation: existing.librarian }, promptConfig: {
                roleOverrides: { continuation: { system: 'Studio-only diction.' } },
                customBlocks: [{ id: 'z', roles: ['continuation'], position: 'before_chat', content: 'Studio-first block.' },
                    { id: 'a', roles: ['continuation'], position: 'before_chat', content: 'Studio-second block.' }],
            } });
            return api.continueStory({ direction: 'Studio-only direction.' });
        });
        expect(result).toBe(true);
        expect(bound.calls).toHaveLength(1);
        expect(bound.calls[0]).toMatchObject({ model: bound.model, temperature: 0.38 });
        const boundPrompt = JSON.stringify(bound.calls[0].messages);
        for (const word of ['A harbour.', 'Studio-only diction.', 'Studio-only direction.', 'Studio-first block.']) expect(boundPrompt).toContain(word);
        expect(boundPrompt.indexOf('Studio-second block.')).toBeGreaterThan(boundPrompt.indexOf('Studio-first block.'));
        const original = await fixture.read(fixture.cards[0]);
        expect(original.at(-1).mes).toContain('The bell rang at the pier.');
        expect(original.at(-1).extra.story_mode.cuts).toHaveLength(1);
        const untouched = (await fixture.read(fixture.cards[1])).at(-1);
        const greetingRequests = [];
        page.on('request', request => {
            if (request.url().endsWith('/api/chats/save') && request.postDataJSON().avatar_url === fixture.cards[1]) {
                greetingRequests.push('save');
            }
            if (request.url().endsWith('/api/neconyan-conversation/aside/event') && request.postDataJSON().source.locator.avatar === fixture.cards[1]) {
                greetingRequests.push('reaction');
            }
        });
        await openSavedStudioChat(page, fixture.cards[1], fixture.filename);
        expect(await page.evaluate(() => window.studioFixture.api.retry())).toBe(false);
        await openSavedStudioChat(page, fixture.cards[0], fixture.filename);
        expect(await page.evaluate(() => {
            const { api } = window.studioFixture;
            api.ctx().extensionSettings.connectionManager.profiles = [];
            return api.retry();
        })).toBe(false);
        expect(greetingRequests).toEqual([]);
        expect((await fixture.read(fixture.cards[0])).at(-1)).toEqual(original.at(-1));
        expect((await fixture.read(fixture.cards[1])).at(-1)).toEqual(untouched);
        expect(bound.calls).toHaveLength(1);
        expect(active.calls).toHaveLength(0);
        await page.evaluate(async () => {
            await window.NeconyanShell.activateMode('roleplay');
            const core = await import('/script.js');
            await core.Generate('continue', { skipNativeRoleplay: true, suppressAutoContinue: true, maxOutputTokens: 32 });
        });
        await expect.poll(() => active.calls.length).toBe(1);
        const roleplayPrompt = JSON.stringify(active.calls[0].messages);
        expect(roleplayPrompt).toContain('The bell rang at the pier.');
        for (const word of ['Studio-only diction.', 'Studio-only direction.', 'Studio-first block.', 'Studio-second block.']) {
            expect(roleplayPrompt).not.toContain(word);
        }
    });
});

test('saved Story Retry adds one selected version to a whole passage and preserves the draft and older alternatives', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        bound.reply = () => 'A green lantern swung.';
        const fixture = await openStudio(page, providers, { native: true, wholePassage: true });
        const original = (await fixture.read(fixture.cards[0])).at(-1);
        await page.evaluate(() => {
            const { api } = window.studioFixture;
            const existing = api.getSettings().roleBindings;
            api.updateSettings({ roleBindings: { ...existing, continuation: { ...existing.librarian, temperature: 0 } },
                promptConfig: { roleOverrides: { continuation: { system: 'Keep the tide marker.' } },
                    customBlocks: [{ id: 'a', roles: ['continuation'], position: 'before_chat', content: 'Anchor before chat.' }] } });
        });
        const composer = page.locator('#send_textarea');
        await composer.fill('Unsent draft stays here.');
        const attachment = page.locator('#file_form_input');
        await attachment.setInputFiles({ name: 'unsent-story-draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Unsent attachment stays local.') });
        await expect.poll(() => page.evaluate(() => window.studioFixture.api.storyRetryAvailability())).toMatchObject({ available: true, role: 'continuation' });
        expect(await page.evaluate(() => window.studioFixture.api.retry())).toBe(true);
        expect(bound.calls).toHaveLength(1);
        expect(active.calls).toHaveLength(0);
        expect(bound.calls[0]).toMatchObject({ model: bound.model, temperature: 0 });
        const prompt = JSON.stringify(bound.calls[0].messages);
        for (const marker of ['Keep the tide marker.', 'Anchor before chat.', 'The tide rose at dawn.']) expect(prompt).toContain(marker);
        expect(prompt).not.toContain('Unsent draft stays here.');
        await expect(composer).toHaveValue('Unsent draft stays here.');
        expect(await attachment.evaluate(input => input.files[0]?.name)).toBe('unsent-story-draft.txt');
        expect(prompt).not.toContain('Unsent attachment stays local.');
        const stored = (await fixture.read(fixture.cards[0])).at(-1);
        expect(stored.swipes).toEqual([...original.swipes, 'A green lantern swung.']);
        expect(stored.swipe_id).toBe(3);
        expect(stored.swipe_info.slice(0, 3).map(info => info.extra.note)).toEqual(['lamp', 'bell', 'sail']);
        await openSavedStudioChat(page, fixture.cards[1], fixture.filename);
        const greeting = (await fixture.read(fixture.cards[1])).at(-1);
        expect(await page.evaluate(() => window.studioFixture.api.storyRetryAvailability())).toMatchObject({ available: false });
        expect(await page.evaluate(() => window.studioFixture.api.retry())).toBe(false);
        expect((await fixture.read(fixture.cards[1])).at(-1)).toEqual(greeting);
        await openSavedStudioChat(page, fixture.cards[0], fixture.filename);
        expect(await page.evaluate(() => window.studioFixture.api.ctx().chat.at(-1).swipe_id)).toBe(3);
        const denied = await page.evaluate(async () => {
            const { api } = window.studioFixture;
            const stop = api.addRequestPreparer(() => { api.ctx().extensionSettings.connectionManager.profiles = []; });
            try { return await api.retry(); } catch { return false; } finally { stop(); }
        });
        expect(denied).toBe(false);
        expect((await fixture.read(fixture.cards[0])).at(-1)).toEqual(stored);
        expect(bound.calls).toHaveLength(1);
        expect(active.calls).toHaveLength(0);
    });
});

test('Follow active retries a saved continuation suffix with the original prefix and an unsent draft', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        const fixture = await openStudio(page, providers, { native: true });
        bound.reply = () => ' The original bell rang.';
        active.reply = () => ' A different bell rang.';
        expect(await page.evaluate(async () => {
            const { api } = window.studioFixture;
            const roles = api.getSettings().roleBindings;
            api.updateSettings({ roleBindings: { ...roles, continuation: roles.librarian } });
            return api.continueStory();
        })).toBe(true);
        await expect(page.locator('#sbstory-retry')).toHaveAttribute('aria-disabled', 'true');
        await expect(page.locator('#sbstory-retry')).toHaveAccessibleDescription(/Follow active/);
        const original = (await fixture.read(fixture.cards[0])).at(-1);
        expect(original.mes).toContain('The original bell rang.');
        await page.evaluate(() => {
            const { api } = window.studioFixture;
            api.updateSettings({ roleBindings: { ...api.getSettings().roleBindings, continuation: { temperature: 0 } } });
            window.dispatchEvent(new CustomEvent('sbstory:role-routing-changed', { detail: { role: 'continuation' } }));
        });
        await page.locator('#send_textarea').fill('Keep this draft.');
        await expect(page.locator('#sbstory-retry')).toHaveAttribute('aria-disabled', 'false');
        await page.keyboard.press('Alt+r');
        await expect.poll(async () => (await fixture.read(fixture.cards[0])).at(-1).mes).toContain('A different bell rang.');
        const retried = (await fixture.read(fixture.cards[0])).at(-1);
        expect(retried.mes).toContain('A harbour.');
        expect(retried.mes).not.toContain('The original bell rang.');
        expect(retried.extra.story_mode.cuts).toEqual(original.extra.story_mode.cuts);
        expect(bound.calls).toHaveLength(1);
        expect(active.calls).toHaveLength(1);
        expect(active.calls[0]).toMatchObject({ model: active.model, temperature: 0 });
        expect(JSON.stringify(active.calls[0].messages)).not.toContain('Keep this draft.');
        await expect(page.locator('#send_textarea')).toHaveValue('Keep this draft.');
    });
});

test('native Story generations on Follow active send the role temperature with server preference or required Notebook context', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        const fixture = await openStudio(page, providers, { native: true });
        active.reply = () => ' The light moved.';
        const names = [];
        page.on('request', request => {
            if (request.url().endsWith('/api/roleplay/workflow/submit')) names.push(request.postDataJSON().name);
        });
        let notebookChecks = 0;
        await page.route('**/api/notebooks/reply-requirements', route => {
            notebookChecks++;
            return route.fulfill({ json: { required: true } });
        });
        for (const location of ['server', 'browser']) {
            expect(await page.evaluate(async location => {
                const { api } = window.studioFixture;
                const { power_user } = await import('/scripts/power-user.js');
                power_user.reply_generation_location = location;
                const existing = api.getSettings().roleBindings;
                api.updateSettings({ roleBindings: { ...existing, continuation: location === 'server' ? { temperature: 0 } : {} } });
                return api.continueStory();
            }, location)).toBe(true);
        }
        expect(names).toEqual(['story.passage', 'story.passage']);
        expect(notebookChecks).toBeGreaterThan(0);
        expect(active.calls).toHaveLength(2);
        expect(active.calls[0]).toMatchObject({ model: active.model, temperature: 0 });
        expect(active.calls[1]).toMatchObject({ model: active.model, temperature: 0.61 });
        expect(bound.calls).toHaveLength(0);
        expect((await fixture.read(fixture.cards[0])).at(-1).mes).toContain('The light moved.');
    });
});

for (const change of ['same-name profile', 'new destination', 'edited preset']) {
    test(`a saved Retry refuses server-side ID, endpoint and preset changes at admission (${change})`, async ({ page }) => {
        await withStoryProviders(async providers => {
            const { active, bound } = providers;
            const fixture = await openStudio(page, providers, { native: true, wholePassage: true });
            await page.evaluate(() => {
                const { api } = window.studioFixture;
                const roles = api.getSettings().roleBindings;
                api.updateSettings({ roleBindings: { ...roles, continuation: roles.librarian } });
            });
            const original = (await fixture.read(fixture.cards[0])).at(-1);
            let submitted;
            let status;
            let failure;
            let stage = 'waiting for the Story swipe submission';
            await page.route('**/api/roleplay/workflow/submit', async route => {
                let resume;
                try {
                    submitted = route.request().postDataJSON();
                    stage = 'changing the saved settings';
                    // Retry has already built its request. Finish pending page saves
                    // and keep autosave out of the external edit until admission.
                    resume = await page.evaluateHandle(async () => {
                        const { pauseSettingsForAccountImport } = await import('/script.js');
                        return pauseSettingsForAccountImport({ flush: false });
                    });
                    const settings = JSON.parse((await fixture.envelope()).settings);
                    const profile = settings.extension_settings.connectionManager.profiles.find(p => p.id === 'studio-bound');
                    if (change === 'same-name profile') Object.assign(profile, { id: 'another-id', name: 'studio-bound', model: active.model, 'api-url': active.url });
                    else if (change === 'new destination') Object.assign(profile, { model: active.model, 'api-url': active.url });
                    if (change === 'edited preset') await fixture.post('/api/presets/save', { apiId: 'openai', name: bound.preset, preset: { temp_openai: 1.73 } });
                    else await fixture.post('/api/settings/save', settings);
                    stage = 'requesting the real admission response';
                    const reply = await route.fetch();
                    status = reply.status();
                    stage = 'delivering the admission response';
                    await route.fulfill({ response: reply });
                    stage = 'waiting for Retry to settle';
                } catch (error) {
                    failure = new Error(`${change} failed while ${stage}`, { cause: error });
                    await route.fulfill({ status: 400, json: { error: 'Fixture could not exercise admission.' } }).catch(() => {});
                } finally {
                    await resume?.evaluate(release => release());
                    await resume?.dispose();
                }
            }, { times: 1 });
            await page.evaluate(() => {
                window.admissionRetry = {};
                return void window.studioFixture.api.retry().then(value => { window.admissionRetry = { value }; },
                    error => { window.admissionRetry = { error: String(error) }; });
            });
            await expect.poll(async () => {
                if (failure) throw failure;
                const outcome = await page.evaluate(() => window.admissionRetry);
                return Object.keys(outcome).length ? outcome : { stage };
            }, { message: `Settle the ${change} admission refusal` }).toEqual({ value: false });
            expect(submitted).toMatchObject({ name: 'story.swipe', storyControls: expect.stringMatching(/^[a-f0-9]{64}$/) });
            expect(status).toBe(409);
            const stored = (await fixture.read(fixture.cards[0])).at(-1);
            expect([stored.mes, stored.swipes, stored.swipe_id]).toEqual([original.mes, original.swipes, original.swipe_id]);
            expect(bound.calls).toHaveLength(0);
            expect(active.calls).toHaveLength(0);
        });
    });
}

test('browser-only whole-passage Retry preserves the draft and older versions and uses Follow active', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        const fixture = await openStudio(page, providers, { native: true, wholePassage: true });
        await page.route('**/api/notebooks/reply-requirements', route => route.fulfill({ json: { required: false } }));
        await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            power_user.reply_generation_location = 'browser';
            const { api } = window.studioFixture;
            api.updateSettings({ roleBindings: { ...api.getSettings().roleBindings, continuation: { temperature: 0.2 } } });
        });
        const composer = page.locator('#send_textarea');
        await composer.fill('Keep this outside the new version.');
        await page.locator('#file_form_input').setInputFiles({ name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Draft attachment.') });
        active.reply = () => 'The new sail was blue.';
        const original = (await fixture.read(fixture.cards[0])).at(-1);
        expect(await page.evaluate(() => window.studioFixture.api.retry())).toBe(true);
        const stored = (await fixture.read(fixture.cards[0])).at(-1);
        expect(stored.swipes).toEqual([...original.swipes, 'The new sail was blue.']);
        expect(stored.swipe_id).toBe(3);
        await expect(composer).toHaveValue('Keep this outside the new version.');
        expect(await page.locator('#file_form_input').evaluate(input => input.files[0]?.name)).toBe('draft.txt');
        expect(active.calls).toHaveLength(1);
        expect(active.calls[0]).toMatchObject({ model: active.model, temperature: 0.2 });
        expect(bound.calls).toHaveLength(0);
    });
});

test('pending continuation Retry survives Stop and a closed page with the entire original still saved', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        const fixture = await openStudio(page, providers, { native: true });
        bound.reply = () => ' The original ending remained.';
        expect(await page.evaluate(() => {
            const { api } = window.studioFixture;
            const roles = api.getSettings().roleBindings;
            api.updateSettings({ roleBindings: { ...roles, continuation: roles.librarian } });
            return api.continueStory();
        })).toBe(true);
        const initial = (await fixture.read(fixture.cards[0])).at(-1);
        await page.evaluate(() => {
            const { api } = window.studioFixture;
            api.updateSettings({ roleBindings: { ...api.getSettings().roleBindings, continuation: { temperature: 0 } } });
        });
        await expect.poll(() => page.evaluate(() => window.studioFixture.api.storyRetryAvailability().available)).toBe(true);
        let release;
        active.reply = () => new Promise(resolve => { release = resolve; });
        try {
            for (const [count, action] of ['stop', 'close'].entries()) {
                await page.evaluate(() => { window.pendingRetry = window.studioFixture.api.retry(); });
                await expect.poll(() => active.calls.length).toBe(count + 1);
                const held = (await fixture.read(fixture.cards[0])).at(-1);
                expect(held.mes).toBe(initial.mes);
                expect(held.extra.story_mode).toEqual(initial.extra.story_mode);
                expect(JSON.stringify(active.calls[count].messages)).not.toContain('The original ending remained.');
                if (action === 'stop') {
                    await page.evaluate(async () => (await import('/script.js')).stopGeneration());
                    release('Unaccepted partial text.');
                    expect(await page.evaluate(() => window.pendingRetry)).toBe(false);
                    expect(await page.evaluate(() => window.studioFixture.api.canUndo())).toBe(true);
                } else {
                    await page.close();
                    release('Late response from a closed page.');
                }
                const after = (await fixture.read(fixture.cards[0])).at(-1);
                expect(after.mes).toBe(initial.mes);
                expect(after.extra.story_mode).toEqual(initial.extra.story_mode);
            }
        } finally { release?.('Finished.'); }
        expect(bound.calls).toHaveLength(1);
    });
});

for (const backend of ['openai', 'textgenerationwebui']) {
    test(`projected suffix Retry matches the active ${backend} Continue prompt on the saved prefix`, async ({ page }) => {
        await withStoryProviders(async providers => {
            const { active, bound } = providers;
            const fixture = await openStudio(page, providers, { native: true });
            await page.route('**/api/notebooks/reply-requirements', route => route.fulfill({ json: { required: false } }));
            await page.route('**/api/backends/text-completions/generate', route => route.request().postDataJSON().api_server === active.url
                ? route.continue() : route.abort());
            await page.evaluate(async ({ backend, endpoint }) => {
                const core = await import('/script.js');
                const { power_user } = await import('/scripts/power-user.js');
                const { api } = window.studioFixture;
                power_user.reply_generation_location = 'browser';
                const card = core.characters[core.this_chid];
                card.data.extensions ??= {};
                card.data.extensions.neconyan_purrks = { enabled: true, items: ['description', 'depth'].map(placement => ({
                    id: placement, label: placement, enabled: true, mode: 'keyword', keywords: ['obsolete ending'],
                    placement, role: 'system', depth: 1, prompt: 'Discarded-only Purrk ' + placement,
                })) };
                if (backend === 'textgenerationwebui') {
                    const { textgenerationwebui_settings: settings } = await import('/scripts/textgen-settings.js');
                    Object.assign(settings, { type: 'ooba', streaming: false, bypass_status_check: true });
                    settings.server_urls.ooba = endpoint;
                    Object.assign(power_user.sysprompt, { enabled: true, content: 'System origin [{{lastMessage}}].', post_history: 'Post origin [{{lastMessage}}].' });
                    core.changeMainAPI(backend);
                    core.setOnlineStatus('Studio text provider');
                } else {
                    const { oai_settings } = await import('/scripts/openai.js');
                    // The fixture's two naming rolls must produce the same letters in both captures.
                    const naming = oai_settings.prompts.find(prompt => prompt.name === 'Name Randomiser + Banned Names');
                    if (naming) {
                        const choices = '{{random::A::B::C::D::E::F::G::H::I::J::K::L::M::N::O::P::R::S::T::V::W::Y}}';
                        naming.content = naming.content.replace(choices, '{{random::F::F}}').replace(choices, '{{random::I::I}}');
                    }
                    const main = oai_settings.prompts.find(prompt => prompt.identifier === 'main');
                    main.content = 'Continue trigger: write about the harbour.';
                    main.injection_trigger = ['continue'];
                    oai_settings.continue_nudge_prompt = 'Resume the exact prefix: {{lastChatMessage}}';
                }
                api.ctx().setExtensionPrompt('studio_origin_probe', 'Original passage [{{lastMessage}}]', 1, 1, false, 0);
                api.updateSettings({ maxTokens: 72, roleBindings: { ...api.getSettings().roleBindings, continuation: { temperature: 0 } } });
            }, { backend, endpoint: active.url });
            active.reply = () => ' The obsolete ending.';
            expect(await page.evaluate(() => window.studioFixture.api.continueStory())).toBe(true);
            const original = (await fixture.read(fixture.cards[0])).at(-1);
            expect(original.mes).toContain('The obsolete ending.');
            active.reply = () => ' The new ending.';
            await expect.poll(() => page.evaluate(() => window.studioFixture.api.storyRetryAvailability().available)).toBe(true);
            expect(await page.evaluate(() => window.studioFixture.api.retry())).toBe(true);
            expect(active.calls).toHaveLength(2);
            expect(bound.calls).toHaveLength(0);
            const [reference, retry] = active.calls;
            const prompt = payload => payload.messages ?? payload.prompt;
            expect(prompt(retry)).toEqual(prompt(reference));
            expect(JSON.stringify(prompt(retry))).toContain('Original passage [A harbour.]');
            expect(JSON.stringify(retry)).not.toContain('obsolete ending');
            expect(JSON.stringify(retry)).not.toContain('Discarded-only Purrk');
            if (backend === 'textgenerationwebui') {
                expect(prompt(retry)).toContain('System origin [A harbour.]');
                expect(prompt(retry)).toContain('Post origin [A harbour.]');
            }
            if (backend === 'openai') expect(JSON.stringify(prompt(retry))).toContain('Continue trigger: write about the harbour.');
            expect(retry.temperature).toBe(0);
            expect(retry.max_tokens ?? retry.max_completion_tokens).toBe(reference.max_tokens ?? reference.max_completion_tokens);
            expect((await fixture.read(fixture.cards[0])).at(-1).mes).toContain('The new ending.');
        });
    });
}

test('changing the active destination during Retry preparation or while awaiting its result preserves the original', async ({ page }) => {
    await withStoryProviders(async providers => {
        const { active, bound } = providers;
        const fixture = await openStudio(page, providers, { native: true });
        active.reply = () => ' The original ending.';
        expect(await page.evaluate(() => window.studioFixture.api.continueStory())).toBe(true);
        const initial = (await fixture.read(fixture.cards[0])).at(-1);
        await expect.poll(() => page.evaluate(() => window.studioFixture.api.storyRetryAvailability().available)).toBe(true);
        expect(await page.evaluate(async endpoint => {
            const { api } = window.studioFixture;
            const { oai_settings } = await import('/scripts/openai.js');
            const url = oai_settings.custom_url;
            const remove = api.addRequestPreparer(() => { oai_settings.custom_url = endpoint; });
            try { return await api.retry(); } finally { oai_settings.custom_url = url; remove(); }
        }, bound.url)).toBe(false);
        expect(active.calls).toHaveLength(1);
        expect(bound.calls).toHaveLength(0);
        let release;
        active.reply = () => new Promise(resolve => { release = resolve; });
        try {
            await page.evaluate(() => { window.pendingRetry = window.studioFixture.api.retry(); });
            await expect.poll(() => active.calls.length).toBe(2);
            await page.evaluate(async endpoint => { (await import('/scripts/openai.js')).oai_settings.custom_url = endpoint; }, bound.url);
            release('A response after the route changed.');
            expect(await page.evaluate(() => window.pendingRetry)).toBe(false);
        } finally { release?.('Finished.'); }
        expect(bound.calls).toHaveLength(0);
        const stored = (await fixture.read(fixture.cards[0])).at(-1);
        expect(stored.mes).toBe(initial.mes);
        expect(stored.extra.story_mode).toEqual(initial.extra.story_mode);
    });
});
