/* global ClipboardEvent, DataTransfer, document, window */
import { expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test as disposableTest } from './neconyan-conversation-durable-fixture.js';
import { dismissOnboardingIfPresent, dismissOpenDialogIfPresent } from './chat-scroll-regression-helpers.js';
import { createCustomCapabilityProvider } from './custom-capability-provider.js';

const BOTH = 'Reasoning levels and samplers for this model come from the endpoint.';
const NOTHING = 'This endpoint does not report what this model accepts. The standard samplers and every reasoning level are shown.';
const TOAST = 'Reasoning Effort Extra High is not available for acme/reasoner-large, so background work used High instead.';
const STATUS_PATH = '/api/backends/chat-completions/status';

let provider;

const test = disposableTest.extend({
    baseURL: async ({ app }, use) => use(app.url),
    // Each test builds its own account so it can choose what was saved before the page opens.
    makeAccount: async ({ app, hasTouch }, use) => {
        const contexts = [];
        await use(async (oai = {}) => {
            const account = await app.account({ phone: hasTouch, seedConversation: false, configureSettings(saved) {
                saved.extension_settings.lockedExtensionsUnlockApplied = true;
                saved.extension_settings.disabledExtensions.push('in-chat-agents', 'guided-generations', 'quick-image-gen');
                saved.power_user.reply_generation_location = 'browser';
                saved.power_user.auto_connect = false;
                saved.main_api = 'openai';
                saved.oai_settings = { ...saved.oai_settings, chat_completion_source: 'custom', custom_url: '', custom_model: '',
                    reasoning_effort: 'auto', custom_reasoning_param_format: 'openai', custom_reasoning_param_name: 'reasoning_effort',
                    custom_reasoning_documented_levels: false, bind_preset_to_connection: false, ...oai };
            } });
            contexts.push(account.context);
            return account;
        });
        for (const context of contexts) await context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    },
});
test.setTimeout(180000);
test.use({ serviceWorkers: 'block' });

test.beforeAll(async () => {
    provider = await createCustomCapabilityProvider();
});
test.afterAll(async () => {
    await provider?.close();
});
test.beforeEach(() => provider.reset());

const phase = process.env.NECONYAN_DISCOVERY_PHASE || 'after';
const shotsDirectory = process.env.NECONYAN_DISCOVERY_SHOTS || '';

async function shot(page, testInfo, size, scene, { keepToasts = false } = {}) {
    const directory = shotsDirectory || testInfo.outputDir;
    mkdirSync(directory, { recursive: true });
    await page.evaluate(keep => { document.activeElement?.blur?.(); if (!keep) window.toastr?.remove?.(); }, keepToasts);
    await page.screenshot({ path: path.join(directory, `${phase}-${size}-${scene}.png`) });
}

/** Open the app and count every model-list request the page sends. */
async function openApp(account, baseURL) {
    const page = await account.context.newPage();
    const statusCalls = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname === STATUS_PATH) statusCalls.push(JSON.parse(request.postData() || '{}'));
    });
    await load(page, baseURL);
    return { page, statusCalls };
}

async function load(page, baseURL, reload = false) {
    if (reload) await page.reload({ waitUntil: 'domcontentloaded' });
    else await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.getElementById('preloader'), null, { timeout: 60000 });
    await dismissOnboardingIfPresent(page);
    await dismissOpenDialogIfPresent(page);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).settingsReady), { timeout: 60000 }).toBe(true);
    await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
    const tour = page.locator('#neconyan-tour-coachmark');
    if (await tour.isVisible()) await tour.locator('[data-tour-coach-skip]').click();
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async wizard => wizard.getByRole('button', { name: 'Skip', exact: true }).click());
}

const openConnections = page => page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
const customModel = page => page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.custom_model);
const onlineStatus = page => page.evaluate(async () => (await import('/script.js')).online_status);
const providerCalls = () => provider.requests.map(request => `${request.method} ${request.path}`);

async function openEffortSelect(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'presets'));
    const drawer = page.locator('#sb-openai-advanced');
    if (!await drawer.locator(':scope > .inline-drawer-content').isVisible()) await drawer.locator(':scope > .inline-drawer-header').click();
    const select = page.locator('#openai_reasoning_effort');
    await select.scrollIntoViewIfNeeded();
    return select;
}

const enabledEfforts = select => select.locator('option').evaluateAll(options => options.filter(option => !option.disabled && !option.hidden).map(option => option.value));
const samplerRowHidden = (page, id) => page.evaluate(selector => {
    const input = document.querySelector(selector);
    const row = input?.closest('.range-block, [data-sb-sampling-control], [data-tg-samplers]');
    return Boolean(row?.hidden || row?.style.display === 'none');
}, id);

async function commitUrl(page, url) {
    const field = page.locator('#custom_api_url_text');
    await field.scrollIntoViewIfNeeded();
    await field.fill('');
    await field.pressSequentially(url, { delay: 15 });
    return field;
}

const modelRow = (page, id) => page.locator(`#model_custom_select_results [data-model-id="${id}"]`);

/** Choose a model the way a person does: from the searchable list that replaces the native select. */
async function pickModel(page, id, mobile) {
    const row = modelRow(page, id);
    await row.scrollIntoViewIfNeeded();
    if (mobile) await row.tap();
    else await row.click();
    await expect.poll(() => customModel(page)).toBe(id);
}

for (const mobile of [true, false]) {
    const size = mobile ? 'phone' : 'desktop';
    test.describe(`Custom endpoint discovery ${size}`, () => {
        test.use({ viewport: mobile ? { width: 393, height: 852 } : { width: 1280, height: 900 }, isMobile: mobile, hasTouch: mobile });

        test('typing sends nothing, committing the URL fills the list without Connect', async ({ makeAccount, baseURL }, testInfo) => {
            const account = await makeAccount();
            const { page, statusCalls } = await openApp(account, baseURL);
            await openConnections(page);
            const statusBefore = await onlineStatus(page);
            const field = await commitUrl(page, provider.url('openrouter'));
            // A half-typed address is a valid URL too; nothing may leave before the field is committed.
            await page.waitForTimeout(1500);
            expect(statusCalls).toHaveLength(0);
            expect(providerCalls()).toEqual([]);

            await field.press('Enter');
            await expect(page.locator('#model_custom_select option[value="acme/reasoner-large"]')).toBeAttached();
            expect(statusCalls).toHaveLength(1);
            expect(statusCalls[0]).toMatchObject({ chat_completion_source: 'custom', custom_url: provider.url('openrouter') });
            expect(statusCalls[0].refresh_capabilities).toBeUndefined();
            expect(await customModel(page)).toBe('');
            // The quiet fetch never touches the connection status.
            expect(await onlineStatus(page)).toBe(statusBefore);
            await expect(page.locator('#custom_capability_source_hint')).toBeHidden();
            await expect(modelRow(page, 'acme/reasoner-large')).toBeVisible();
            // Filling the list quietly picks nothing for the person.
            await expect(page.locator('#model_custom_select_results [aria-pressed="true"]')).toHaveCount(0);
            await page.locator('#model_custom_select_results').scrollIntoViewIfNeeded();
            await shot(page, testInfo, size, 'url-committed');

            await pickModel(page, 'acme/reasoner-large', mobile);
            const hint = page.locator('#custom_capability_source_hint');
            await expect(hint).toBeVisible();
            await expect(hint).toHaveText(BOTH);
            await hint.scrollIntoViewIfNeeded();
            await shot(page, testInfo, size, 'reported');
            expect(await samplerRowHidden(page, '#freq_pen_openai')).toBe(true);
            expect(await samplerRowHidden(page, '#pres_pen_openai')).toBe(true);
            expect(await samplerRowHidden(page, '#min_p_openai')).toBe(false);
            expect(await samplerRowHidden(page, '#temp_openai')).toBe(false);
            const select = await openEffortSelect(page);
            expect(await enabledEfforts(select)).toEqual(['auto', 'none', 'low', 'medium', 'high']);
            await expect(page.locator('#native_reasoning_effort_hint')).toContainText('This model supports');
            await shot(page, testInfo, size, 'reported-effort');

            // A plain endpoint: the list fills, the label says nothing was reported and every level stays.
            await openConnections(page);
            const plainField = await commitUrl(page, provider.url('plain'));
            await plainField.press('Enter');
            await expect(page.locator('#model_custom_select option[value="plain-model"]')).toBeAttached();
            await pickModel(page, 'plain-model', mobile);
            await expect(hint).toHaveText(NOTHING);
            await hint.scrollIntoViewIfNeeded();
            await shot(page, testInfo, size, 'not-reported');
            expect(await samplerRowHidden(page, '#freq_pen_openai')).toBe(false);
            expect(await enabledEfforts(await openEffortSelect(page))).toEqual(['auto', 'none', 'min', 'low', 'medium', 'high', 'xhigh', 'max']);

            // Pasting a whole address counts as committing it.
            await openConnections(page);
            await page.evaluate(url => {
                const input = document.querySelector('#custom_api_url_text');
                const data = new DataTransfer();
                data.setData('text/plain', url);
                input.value = url;
                input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
            }, provider.url('litellm'));
            await expect(page.locator('#model_custom_select option[value="lite-think"]')).toBeAttached();

            const calls = providerCalls();
            expect(calls.some(call => call.includes('chat/completions'))).toBe(false);
            expect(calls.filter(call => !call.startsWith('GET ')).every(call => call.startsWith('POST /ollama/api/show'))).toBe(true);
            await page.close();
        });

        test('an address that failed to answer is read again when it is entered again', async ({ makeAccount, baseURL }) => {
            const account = await makeAccount();
            const { page, statusCalls } = await openApp(account, baseURL);
            await openConnections(page);
            const statusRoute = url => url.pathname === STATUS_PATH;
            await page.route(statusRoute, route => route.fulfill({ json: { error: true } }));
            const field = await commitUrl(page, provider.url('plain'));
            await field.press('Enter');
            await expect.poll(() => statusCalls.length).toBe(1);
            await page.unroute(statusRoute);

            await field.fill('');
            await field.press('Enter');
            await commitUrl(page, provider.url('plain'));
            await field.press('Enter');
            await expect(modelRow(page, 'plain-model')).toBeVisible();
            expect(statusCalls).toHaveLength(2);
            await page.close();
        });

        test('opening the app fills the list from the saved address once, and remembers a plain endpoint', async ({ makeAccount, baseURL }, testInfo) => {
            const account = await makeAccount({ custom_url: provider.url('openrouter'), custom_model: 'acme/reasoner-large' });
            const { page, statusCalls } = await openApp(account, baseURL);
            // The app already reconnects to the saved address on open; that one request now brings the reports too.
            await expect.poll(() => statusCalls.length, { timeout: 20000 }).toBe(1);
            expect(statusCalls[0]).toMatchObject({ chat_completion_source: 'custom', custom_url: provider.url('openrouter') });
            expect(statusCalls[0].refresh_capabilities).toBeUndefined();
            await openConnections(page);
            await expect(page.locator('#model_custom_select option[value="acme/reasoner-large"]')).toBeAttached();
            await expect(page.locator('#model_custom_select')).toHaveValue('acme/reasoner-large');
            const hint = page.locator('#custom_capability_source_hint');
            await expect(hint).toHaveText(BOTH);
            await page.locator('#model_custom_select_results').scrollIntoViewIfNeeded();
            await shot(page, testInfo, size, 'after-reload');
            await page.waitForTimeout(1000);
            expect(statusCalls).toHaveLength(1);
            expect(providerCalls()).toEqual(['GET /openrouter/v1/models']);

            // A plain endpoint is looked up once; opening the app again only reads its model list.
            const field = await commitUrl(page, provider.url('plain'));
            await field.press('Enter');
            await expect(page.locator('#model_custom_select option[value="plain-model"]')).toBeAttached();
            await expect.poll(() => account.post('/api/settings/get', {}).then(body => JSON.parse(body.settings).oai_settings.custom_url), { timeout: 15000 })
                .toBe(provider.url('plain'));
            const lookups = providerCalls().filter(call => call.includes('/plain/') || call.includes('/api/') || call.includes('/model'));
            provider.reset();
            statusCalls.length = 0;
            await load(page, baseURL, true);
            await expect.poll(() => statusCalls.length, { timeout: 20000 }).toBe(1);
            await expect.poll(() => providerCalls()).toEqual(['GET /plain/v1/models']);
            expect(lookups.length).toBeGreaterThan(1);
            await page.close();
        });

        test('background work steps an unreported level down and says so once', async ({ makeAccount, baseURL }, testInfo) => {
            const account = await makeAccount({ custom_url: provider.url('openrouter'), custom_model: 'acme/reasoner-large', reasoning_effort: 'xhigh' });
            const { page } = await openApp(account, baseURL);
            await openConnections(page);
            await page.locator('#api_button_openai').scrollIntoViewIfNeeded();
            await page.locator('#api_button_openai').click();
            await expect.poll(() => page.evaluate(async () => (await import('/script.js')).online_status), { timeout: 20000 }).not.toBe('no_connection');
            await page.evaluate(() => window.NeconyanShell.closeTab?.('left'));

            await page.evaluate(text => {
                const info = window.toastr.info.bind(window.toastr);
                window.stepDownToasts = 0;
                window.toastr.info = (message, ...rest) => {
                    if (String(message) === text) window.stepDownToasts += 1;
                    return info(message, ...rest);
                };
            }, TOAST);

            // A server job (a plain text prompt) carries the notice back on its job record.
            await page.evaluate(async () => (await import('/script.js')).generateRaw({ prompt: 'Say hi.' }));
            const toast = page.locator('#toast-container .toast-info', { hasText: TOAST });
            await expect(toast).toHaveCount(1, { timeout: 15000 });
            await shot(page, testInfo, size, 'step-down-toast', { keepToasts: true });

            // The page path (a message list) carries it in a response header; the same notice is not repeated.
            const headerSeen = page.waitForResponse(response => new URL(response.url()).pathname === '/api/backends/chat-completions/generate');
            await page.evaluate(async () => (await import('/script.js')).generateRaw({ prompt: [{ role: 'user', content: 'Say hi again.' }] }));
            const header = (await headerSeen).headers()['x-neconyan-reasoning-step-down'];
            expect(JSON.parse(decodeURIComponent(header))).toEqual({ model: 'acme/reasoner-large', requested: 'xhigh', sent: 'high' });
            await page.waitForTimeout(500);
            expect(await page.evaluate(() => window.stepDownToasts)).toBe(1);

            const chats = provider.requests.filter(request => request.path.endsWith('/chat/completions'));
            expect(chats).toHaveLength(2);
            for (const chat of chats) {
                expect(chat.body.reasoning_effort).toBe('high');
                expect(chat.body).not.toHaveProperty('frequency_penalty');
                expect(chat.body).not.toHaveProperty('reasoning_effort_step_down');
            }
            await page.close();
        });
    });
}
