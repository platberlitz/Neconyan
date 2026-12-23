/* global document, window */
import { expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test as disposableTest } from './neconyan-conversation-durable-fixture.js';
import { ANSWER, PLAN, TOOL_ANSWER, createThinkingProvider } from './custom-thinking-provider.js';
import { dismissOnboardingIfPresent, dismissOpenDialogIfPresent, isScopedSettingsRead } from './chat-scroll-regression-helpers.js';

const test = disposableTest.extend({
    baseURL: async ({ app }, use) => use(app.url),
    provider: async ({ app }, use) => {
        expect(app.url).toBeTruthy();
        const provider = await createThinkingProvider();
        try {
            await use(provider);
        } finally {
            await provider.close();
        }
    },
    page: async ({ app, viewport, hasTouch }, use) => {
        const account = await app.account({ phone: hasTouch, seedConversation: false, configureSettings(saved) {
            saved.extension_settings.lockedExtensionsUnlockApplied = true;
            saved.extension_settings.disabledExtensions.push('in-chat-agents', 'guided-generations', 'quick-image-gen');
            saved.power_user.reply_generation_location = 'browser';
            saved.power_user.continue_on_send = false;
            Object.assign(saved.power_user.auto_continue ??= {}, { enabled: false });
        } });
        await account.post('/api/secrets/write', { key: 'api_key_custom', value: 'custom-key', label: 'Custom' });
        for (const name of ['openai', 'claude', 'makersuite']) await account.post('/api/secrets/write', { key: `api_key_${name}`, value: `saved-${name}-key`, label: 'Saved' });
        const page = await account.context.newPage();
        if (viewport) await page.setViewportSize(viewport);
        try {
            await use(page);
        } finally {
            await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
            await account.context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
        }
    },
});
test.setTimeout(150000);
test.use({ serviceWorkers: 'block' });

// 'before' runs on the base tree and 'after' on the candidate; pictures go to NECONYAN_REASONING_SHOTS when it is set.
const phase = process.env.NECONYAN_REASONING_PHASE || 'after';
const shotsDirectory = process.env.NECONYAN_REASONING_SHOTS || '';

async function shot(page, testInfo, size, scene, target = page) {
    const directory = shotsDirectory || testInfo.outputDir;
    mkdirSync(directory, { recursive: true });
    await page.evaluate(() => { document.activeElement?.blur?.(); window.toastr?.remove?.(); });
    await target.screenshot({ path: path.join(directory, `${phase}-${size}-${scene}.png`) });
}

// A pooled keep-alive socket can be closed by the server just as Playwright reuses it (ECONNRESET).
const fetchUnpooled = route => route.fetch({ headers: { ...route.request().headers(), connection: 'close' } });


// levels: true keeps the documented levels only, which is what a new connection does.
async function prepare(page, baseURL, { model = 'smol-kimi/kimi-k3', effort = 'auto', format = 'openai', name = 'reasoning_effort', levels = false, seedProfile = null, live = false } = {}) {
    const origin = new URL(baseURL).origin;
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    await page.context().route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (live) return route.continue();
        if (seedProfile && url.pathname === '/api/settings/get') {
            if (isScopedSettingsRead(route.request())) return route.continue();
            const response = await fetchUnpooled(route);
            const envelope = await response.json();
            if (typeof envelope.settings !== 'string') return route.fulfill({ response, json: envelope });
            const saved = JSON.parse(envelope.settings);
            saved.extension_settings.connectionManager = { ...saved.extension_settings.connectionManager, profiles: [seedProfile], selectedProfile: seedProfile.id };
            return route.fulfill({ response, json: { ...envelope, settings: JSON.stringify(saved) } });
        }
        if (url.pathname === '/api/mewmory/config/get') {
            const response = await fetchUnpooled(route);
            const data = await response.json();
            Object.assign(data.config, { enableNewChats: false, autoUpdate: false, autoHide: false });
            return route.fulfill({ response, json: data });
        }
        if (['/api/notebooks/reply-requirements', '/api/mewmory/inspect', '/api/mewmory/prepare', '/api/resumable-generations/list'].includes(url.pathname)) return route.continue();
        if (url.pathname.startsWith('/api/') && !/^\/api\/(settings|secrets|presets|characters|chats|groups|avatars|backgrounds|worldinfo|content|themes|quick-replies|users|stats|tokenizers|chat-navigation)\//.test(url.pathname)
            && !['/api/ping', '/api/extensions/discover'].includes(url.pathname)) return route.abort();
        return route.continue();
    });
    await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.getElementById('preloader'), null, { timeout: 60000 });
    await expect.poll(() => page.evaluate(async () => Boolean((await import('/script.js')).settingsReady || document.querySelector('dialog[open] .onboarding'))), { timeout: 60000 }).toBe(true);
    await dismissOnboardingIfPresent(page);
    const welcomeSave = page.locator('dialog[open]:has(.onboarding) .popup-button-ok');
    if (await welcomeSave.isVisible()) await welcomeSave.click();
    await dismissOpenDialogIfPresent(page);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).settingsReady), { timeout: 60000 }).toBe(true);
    await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
    const tour = page.locator('#neconyan-tour-coachmark');
    if (await tour.isVisible()) await tour.locator('[data-tour-coach-skip]').click();
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async wizard => wizard.getByRole('button', { name: 'Skip', exact: true }).click());
    await page.evaluate(async ({ model, effort, format, name, levels }) => {
        const core = await import('/script.js');
        const openai = await import('/scripts/openai.js');
        const response = await fetch('/api/settings/get', { method: 'POST', headers: core.getRequestHeaders(), body: '{}' });
        openai.loadOpenAISettings(await response.json(), { ...structuredClone(openai.oai_settings), custom_model: model,
            reasoning_effort: effort, custom_reasoning_param_format: format, custom_reasoning_param_name: name,
            custom_reasoning_offer_all_levels: !levels, bind_preset_to_connection: false, stream_openai: false, send_if_empty: '' });
        const character = core.characters.findIndex(item => item.name === 'Durable Nova');
        if (character < 0) throw new Error('The owned reasoning fixture character is missing.');
        await core.selectCharacterById(character, { switchMenu: false });
    }, { model, effort, format, name, levels });
    await openConnections(page);
    await page.locator('#main_api').selectOption('openai');
    await page.locator('#chat_completion_source').selectOption('custom');
    await setModel(page, model);
}

const openConnections = page => page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
const setModel = (page, model) => page.evaluate(value => window.$('#custom_model_id').val(value).trigger('input'), model);

async function openEffortSelect(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    const drawer = page.locator('#sb-openai-advanced');
    if (!await drawer.locator(':scope > .inline-drawer-content').isVisible()) await drawer.locator(':scope > .inline-drawer-header').click();
    const select = page.locator('#openai_reasoning_effort');
    await select.scrollIntoViewIfNeeded();
    return select;
}

async function openParametersPopup(page) {
    const button = page.locator('#customize_additional_parameters');
    // The button sits inside the collapsed 'Connection tools' disclosure.
    await page.evaluate(() => { document.querySelector('#customize_additional_parameters')?.closest('details')?.setAttribute('open', ''); });
    await button.scrollIntoViewIfNeeded();
    await button.click();
    const popup = page.locator('dialog[open]');
    await expect(popup.locator('#custom_reasoning_param_format')).toBeVisible();
    return popup;
}


/** Points Custom at the fake provider in the given format, then connects. */
async function connect(page, provider, model, format = 'chat') {
    await openConnections(page);
    if (phase === 'after') {
        await page.locator('#custom_api_format').selectOption(format);
        await expect(page.locator('#custom_api_format_path')).toHaveText({ chat: '/chat/completions', responses: '/responses', claude: '/messages', gemini: '/models/…:generateContent' }[format]);
    }
    await page.locator('#custom_api_url_text').fill(provider.url);
    await page.locator('#custom_api_url_text').dispatchEvent('change');
    await setModel(page, model);
    await page.locator('#api_button_openai').click();
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).online_status)).not.toBe('no_connection');
    await setModel(page, model);
}

const configure = (page, values) => page.evaluate(async changes => {
    Object.assign((await import('/scripts/openai.js')).oai_settings, changes);
}, values);

async function closePanel(page) {
    const close = page.locator('#left-nav-panel .sb-shell-close');
    if (await close.isVisible()) await close.click();
}

async function sendMessage(page, text) {
    await closePanel(page);
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
}

const ROUTES = [
    { name: 'gemini-chat', model: 'gemini-helium', format: 'chat' },
    { name: 'gpt-responses', model: 'gpt-6.3-astra', format: 'responses' },
    { name: 'claude-messages', model: 'claude-sonnet-5-6', format: 'claude' },
    { name: 'gemini-native', model: 'gemini-helium', format: 'gemini' },
];

for (const mobile of [false, true]) {
    const size = mobile ? 'phone' : 'desktop';
    test.describe(`Custom thoughts on ${size}`, () => {
        test.use({ viewport: mobile ? { width: 393, height: 852 } : { width: 1280, height: 900 }, isMobile: mobile, hasTouch: mobile });

        test(`thoughts appear above the reply, streamed and not (${size})`, async ({ page, baseURL, provider }, testInfo) => {
            test.setTimeout(300000);
            await prepare(page, baseURL, { model: 'gemini-helium', effort: 'high', levels: true, live: true });
            for (const route of phase === 'after' ? ROUTES : ROUTES.slice(0, 1)) {
                for (const streaming of [false, true]) {
                    await test.step(`${route.name} ${streaming ? 'streamed' : 'whole'}`, async () => {
                        await connect(page, provider, route.model, route.format);
                        await configure(page, { stream_openai: streaming, show_thoughts: true });
                        provider.reset();
                        await sendMessage(page, `Which road, ${route.name}?`);
                        const reply = page.locator('#chat .mes:not([is_user="true"])').last();
                        await expect(reply.locator('.mes_text')).toHaveText(ANSWER);
                        await expect(page.locator('#send_but')).toBeVisible();
                        if (phase === 'after') {
                            await expect(reply.locator('.mes_reasoning')).toHaveText(PLAN);
                            if (!await reply.locator('.mes_reasoning').isVisible()) await reply.locator('.mes_reasoning_header').click();
                            await expect(reply.locator('.mes_reasoning')).toBeVisible();
                        }
                        const calls = provider.generations;
                        expect(calls.length).toBeGreaterThan(0);
                        for (const call of calls) expect(call.key).toBe('custom-key');
                        await shot(page, testInfo, size, `reply-${route.name}-${streaming ? 'streamed' : 'whole'}`);
                    });
                }
            }
        });

        test(`API Format says where thoughts are available and is saved (${size})`, async ({ page, baseURL, provider }, testInfo) => {
            await prepare(page, baseURL, { model: 'gpt-6.3-astra', levels: true, live: true });
            await configure(page, { show_thoughts: true });
            await connect(page, provider, 'gpt-6.3-astra');
            await page.locator('#custom_api_url_text').evaluate(element => element.scrollIntoView({ block: 'start' }));
            await shot(page, testInfo, size, 'connections-gpt');
            if (phase === 'after') {
                const hint = page.locator('#custom_thought_format_hint');
                await expect(hint).toContainText('choose OpenAI Responses');
                await setModel(page, 'claude-sonnet-5-6');
                await expect(hint).toContainText('choose Claude Messages');
                await setModel(page, 'gemini-helium');
                await expect(hint).toBeHidden();
                const box = await page.locator('#custom_api_format').boundingBox();
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(mobile ? 393 : 1280);
                if (mobile) expect(box.height).toBeGreaterThanOrEqual(44);
                await page.locator('#custom_api_format').selectOption('claude');
                await expect(hint).toBeHidden();
                await page.evaluate(async () => (await import('/script.js')).saveSettings());
                await page.reload();
                await page.waitForFunction(() => !document.getElementById('preloader'), null, { timeout: 60000 });
                await expect.poll(() => page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.custom_api_format)).toBe('claude');
            }
        });

        test(`Additional Parameters explains what the format uses (${size})`, async ({ page, baseURL, provider }, testInfo) => {
            await prepare(page, baseURL, { model: 'gemini-helium', levels: true, live: true });
            await connect(page, provider, 'gemini-helium');
            let popup = await openParametersPopup(page);
            await popup.locator('#custom_reasoning_param_format').evaluate(element => element.scrollIntoView({ block: 'center' }));
            await shot(page, testInfo, size, 'parameters-chat');
            if (phase !== 'after') return;
            await popup.locator('#custom_thought_request').selectOption('off');
            await popup.locator('.popup-button-ok, .popup-button-close').locator('visible=true').first().click();
            expect(await page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.custom_thought_request)).toBe('off');
            await page.locator('#custom_api_format').selectOption('claude');
            await page.evaluate(() => { document.querySelector('#customize_additional_parameters')?.closest('details')?.setAttribute('open', ''); });
            await page.locator('#customize_additional_parameters').click();
            popup = page.locator('dialog[open]');
            await expect(popup.locator('.sb-custom-params-format-note')).toBeVisible();
            await expect(popup.locator('#custom_thought_request')).toBeDisabled();
            await popup.locator('#custom_reasoning_param_format').evaluate(element => element.scrollIntoView({ block: 'center' }));
            await shot(page, testInfo, size, 'parameters-claude');
        });

        test(`Helium offers neither Maximum nor None and a saved Maximum is explained (${size})`, async ({ page, baseURL }, testInfo) => {
            await prepare(page, baseURL, { model: 'gemini-helium', effort: 'max', levels: true });
            for (const model of ['gemini-helium', 'google/gemini-helium', '[proxy]gemini-helium', 'models/gemini-4-helium']) {
                await openConnections(page);
                await setModel(page, model);
                const select = await openEffortSelect(page);
                if (phase === 'after') {
                    await expect(select.locator('option[value="max"]')).toBeDisabled();
                    await expect(select.locator('option[value="xhigh"]')).toBeEnabled();
                    await expect(select).toHaveAttribute('data-reasoning-unavailable', 'true');
                }
                if (model === 'gemini-helium') await shot(page, testInfo, size, 'helium-saved-maximum');
            }
            await closePanel(page);
            await page.locator('#sb-reasoning-effort-button').click();
            const picker = page.locator('#sb-reasoning-effort-picker');
            await expect(picker).toBeVisible();
            if (phase === 'after') await expect(picker.getByRole('option', { name: 'Maximum', exact: true })).toHaveCount(0);
            if (phase === 'after') await expect(picker.getByRole('option', { name: 'None', exact: true })).toHaveCount(0);
            await shot(page, testInfo, size, 'helium-picker');
        });

        test(`samplers a native model refuses are hidden (${size})`, async ({ page, baseURL }, testInfo) => {
            await prepare(page, baseURL, { model: 'gemini-helium', levels: true });
            const cases = [
                { name: 'gpt-6.3-astra', source: 'openai_responses', setting: 'openai_model', model: 'gpt-6.3-astra', temperature: false, topP: false },
                { name: 'custom-gpt-6.3-astra', source: 'custom', setting: 'custom_model', model: 'gpt-6.3-astra', temperature: false, topP: false, bias: false },
                { name: 'custom-plain-model', source: 'custom', setting: 'custom_model', model: 'plain-model', temperature: true, topP: true, bias: true },
                { name: 'openai-gpt-6.3-astra', source: 'openai', setting: 'openai_model', model: 'gpt-6.3-astra', temperature: false, topP: false, bias: false },
                { name: 'gemini-helium', source: 'makersuite', setting: 'google_model', model: 'gemini-helium', temperature: false, topP: false },
                { name: 'claude-opus-4-8', source: 'claude', setting: 'claude_model', model: 'claude-opus-4-8', temperature: false, topP: false },
                { name: 'claude-sonnet-4-6', source: 'claude', setting: 'claude_model', model: 'claude-sonnet-4-6', temperature: true, topP: true },
            ];
            for (const item of cases) {
                await openConnections(page);
                await page.locator('#chat_completion_source').selectOption(item.source);
                await page.evaluate(async ({ setting, model }) => {
                    const { oai_settings } = await import('/scripts/openai.js');
                    oai_settings[setting] = model;
                    oai_settings.reasoning_effort = 'auto';
                    window.$('#openai_reasoning_effort').val('auto').trigger('input');
                }, item);
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'sampling'));
                await expect(page.locator('#sb-sampling-openai')).toBeVisible();
                if (phase === 'after') {
                    await expect(page.locator('#temp_openai')).toBeVisible({ visible: item.temperature });
                    await expect(page.locator('#top_p_openai')).toBeVisible({ visible: item.topP });
                }
                if (phase === 'after' && 'bias' in item) await expect(page.locator('#openai_logit_bias_preset')).toBeVisible({ visible: item.bias });
                if (item.name === 'claude-sonnet-4-6') {
                    const note = page.locator('#sb-sampling-openai').getByText('Temperature is sent.');
                    if (phase === 'after') await note.evaluate(element => element.scrollIntoView({ block: 'end' }));
                }
                await shot(page, testInfo, size, `samplers-${item.name}`);
            }
        });

        test(`a tool call gets its signature back, but only on the model that wrote it (${size})`, async ({ page, baseURL, provider }) => {
            test.skip(phase !== 'after', 'The base tree has nothing to send back');
            test.setTimeout(300000);
            await prepare(page, baseURL, { model: 'gemini-helium', effort: 'high', levels: true, live: true });
            await page.evaluate(async () => {
                const { ToolManager } = await import('/scripts/tool-calling.js');
                ToolManager.registerFunctionTool({ name: 'look_up', displayName: 'Look up', description: 'Look up a road.',
                    parameters: { type: 'object', properties: {} }, action: async () => 'north', formatMessage: () => '' });
            });
            for (const route of ROUTES) {
                for (const streaming of [false, true]) {
                    await test.step(`${route.name} ${streaming ? 'streamed' : 'whole'}`, async () => {
                        await connect(page, provider, route.model, route.format);
                        await configure(page, { stream_openai: streaming, show_thoughts: true, function_calling: true });
                        provider.reset();
                        await sendMessage(page, `Look it up, ${route.name}.`);
                        // The previous step can leave the same text on screen, so the two requests come first.
                        await expect.poll(() => provider.generations.length, { timeout: 30000 }).toBe(2);
                        await expect(page.locator('#chat .mes:not([is_user="true"])').last().locator('.mes_text')).toHaveText(TOOL_ANSWER);
                        expect(JSON.stringify(provider.generations[1].body)).toMatch(/google-signature|openai-encrypted|claude-signature/);
                        await expect(page.locator('#send_but')).toBeVisible();
                        // The same turn, answered again by another model.
                        await connect(page, provider, 'plain-model');
                        provider.reset();
                        await closePanel(page);
                        await page.evaluate(async () => { await (await import('/script.js')).Generate('regenerate'); });
                        await expect.poll(() => provider.generations.length).toBeGreaterThan(0);
                        expect(JSON.stringify(provider.generations[0].body)).not.toMatch(/google-signature|openai-encrypted|claude-signature/);
                        await expect(page.locator('#send_but')).toBeVisible();
                    });
                }
            }
        });
    });
}
