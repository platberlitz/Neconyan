/* global document, window */
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { dismissOnboardingIfPresent, dismissOpenDialogIfPresent, isScopedSettingsRead, trackNavigationErrors } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' }, hasTouch: true });
test.setTimeout(120000);

const models = {
    nanogpt: [
        {
            id: 'deepseek/deepseek-v4.1-flash', supported_parameters: ['stop'],
            sampling_parameters: {
                scope: 'automatic_routes', status: 'partial',
                providers: [{ provider: 'deepseek', status: 'declared', supported_parameters: ['temperature', 'top_p'], constraints: { temperature: { maximum: 2 } } }],
            },
        },
        {
            id: 'vendor/limits',
            sampling_parameters: {
                scope: 'automatic_routes', status: 'declared', supported_parameters: [],
                providers: [{
                    provider: 'deepseek', status: 'declared', supported_parameters: ['temperature', 'top_k', 'seed'],
                    conditional_parameters: ['temperature'],
                    constraints: { temperature: { minimum: 0.123, maximum: 0.758 }, top_k: { minimum: 10, maximum: 50 }, seed: { minimum: 4 } },
                }],
            },
        },
        { id: 'vendor/all', sampling_parameters: {
            scope: 'automatic_routes', status: 'declared', supported_parameters: ['temperature', 'top_k', 'seed'],
        } },
        { id: 'openai/gpt-oss-20b', open_weights: true },
        { id: 'openai/gpt-4o', open_weights: true },
        { id: 'anthropic/claude-sonnet-5', open_weights: true },
    ],
    custom: [
        { id: 'local-unknown' },
        { id: 'local-typical', supported_parameters: ['temperature', 'top_p', 'typical_p'] },
    ],
};

async function fixture(page, initialSettings = {}) {
    const { errors, navigate } = trackNavigationErrors(page);
    let settings, envelopePromise;
    const state = { statusSources: [], generationRequests: [], saved: null, key: 'key-a' };
    await page.route(/https?:\/\/(?!127\.0\.0\.1(?::|\/))/, route => route.abort());
    await page.route(/\/api\/.*\/(?:generate|generate-quiet)(?:\?|$)/, route => {
        state.generationRequests.push(route.request().url());
        return route.fulfill({ status: 503, json: { error: 'Local sampler UI check' } });
    });
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const envelope = await (envelopePromise ??= route.fetch().then(response => response.json()));
        if (!settings) {
            settings = JSON.parse(envelope.settings);
            settings.main_api = 'openai';
            settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
            Object.assign(settings.oai_settings, {
                chat_completion_source: 'nanogpt', nanogpt_model: 'openai/gpt-oss-20b',
                custom_model: 'local-unknown', custom_url: 'http://127.0.0.1:9/v1',
                typical_p_openai: 1, reverse_proxy: '', ...initialSettings,
            });
            delete settings.oai_settings.model_sampler_metadata;
        }
        await route.fulfill({ json: { ...envelope, settings: JSON.stringify(settings) } });
    });
    await page.route('**/api/settings/save', async route => {
        let bytes = route.request().postDataBuffer();
        if (route.request().headers()['content-encoding'] === 'gzip') bytes = gunzipSync(bytes);
        settings = JSON.parse(bytes.toString());
        settings._version = Math.max(Date.now(), Number(settings._version || 0) + 1);
        state.saved = settings;
        await route.fulfill({ json: { version: settings._version } });
    });
    await page.route('**/api/nanogpt/providers', route => route.fulfill({ json: [{ id: 'deepseek', label: 'DeepSeek' }] }));
    await page.route('**/api/nanogpt/models/providers', route => route.fulfill({ json: { supportsProviderSelection: true, providers: ['deepseek'] } }));
    await page.route('**/api/nanogpt/credits', route => route.fulfill({ json: { balance: 0, credits: 0 } }));
    await page.route('**/api/secrets/read', route => route.fulfill({ json: {
        api_key_nanogpt: ['key-a', 'key-b'].map(id => ({ id, active: state.key === id })),
        api_key_openai: [{ id: 'other', active: true }],
    } }));
    await page.route('**/api/secrets/rotate', route => {
        state.key = route.request().postDataJSON().id;
        return route.fulfill({ json: {} });
    });
    await page.route('**/api/backends/chat-completions/status', route => {
        const source = route.request().postDataJSON().chat_completion_source;
        state.statusSources.push(source);
        if (source === 'nanogpt' && state.key === 'key-b') {
            return route.fulfill({ json: { data: [tierModel('vendor/limits', ['top_k']), tierModel('vendor/cold', ['top_k'])] } });
        }
        return route.fulfill({ json: { data: models[source] ?? [] } });
    });
    const ready = async () => {
        await navigate(() => page.goto('/', { waitUntil: 'domcontentloaded' }));
        await page.waitForFunction(() => !document.getElementById('preloader'), null, { timeout: 60000 });
        await dismissOnboardingIfPresent(page);
        await dismissOpenDialogIfPresent(page);
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).settingsReady)).toBe(true);
    };
    await ready();
    return { state, errors, ready };
}

async function open(page, tab) {
    await page.evaluate(tab => window.NeconyanShell.openTab('left', tab), tab);
    await expect(page.locator(tab === 'sampling' ? '#sb-sampling-openai' : '#main_api')).toBeVisible();
}

async function noOverflow(page) {
    const width = page.viewportSize().width;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    const card = page.locator('[data-sb-sampling-control="#typical_p_openai"]');
    const box = await card.boundingBox();
    expect(box.width).toBeGreaterThan(160);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
}

for (const width of [1280, 1024, 997, 768, 390, 320]) {
    test(`Chat Completion samplers stay usable at ${width}px`, async ({ page }, info) => {
        await page.setViewportSize({ width, height: 900 });
        const { errors, state } = await fixture(page);
        await open(page, 'sampling');
        const counter = page.locator('#typical_p_counter_openai');
        await expect(counter).toBeVisible();
        await counter.scrollIntoViewIfNeeded();
        await counter.tap();
        await counter.fill('0.65');
        await counter.press('Tab');
        await expect.poll(() => state.saved?.oai_settings.typical_p_openai).toBe(0.65);
        await page.locator('#typical_p_openai').focus();
        await expect(page.locator('#typical_p_openai')).toBeFocused();
        expect((await page.locator('#typical_p_openai').boundingBox()).width).toBeGreaterThanOrEqual(90);
        expect((await counter.boundingBox()).width).toBeGreaterThanOrEqual(76);
        await noOverflow(page);
        await page.screenshot({ path: info.outputPath(`sampling-${width}.png`) });
        expect(errors).toEqual([]);
        expect(state.generationRequests).toEqual([]);
    });
}

test('status metadata and model switches retain hidden sampling values through reload', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    const { errors, ready, state } = await fixture(page);
    await open(page, 'api');
    await page.locator('#api_button_openai').click();
    await expect.poll(() => state.statusSources.includes('nanogpt')).toBe(true);
    await expect(page.locator('#model_nanogpt_select option[value="openai/gpt-4o"]')).toBeAttached();
    await open(page, 'sampling');
    await page.locator('#typical_p_counter_openai').fill('0.625');
    await page.locator('#typical_p_counter_openai').press('Tab');
    await expect.poll(() => state.saved?.oai_settings.typical_p_openai).toBe(0.625);
    for (const model of ['openai/gpt-4o', 'anthropic/claude-sonnet-5']) {
        await open(page, 'api');
        await page.locator(`#model_nanogpt_select_results [data-model-id="${model}"]`).click();
        await expect(page.locator('#model_nanogpt_select')).toHaveValue(model);
        await open(page, 'sampling');
        await expect(page.locator('#typical_p_openai')).toBeHidden();
    }
    await open(page, 'api');
    await expect(page.locator('#sb-sampling-openai .sb-chat-sampling-empty')).toBeAttached();
    await page.locator('#chat_completion_source').selectOption('custom');
    await page.locator('#custom_model_id').fill('local-unknown');
    await page.locator('#api_button_openai').click();
    await expect.poll(() => state.statusSources.includes('custom')).toBe(true);
    await open(page, 'sampling');
    await expect(page.locator('#typical_p_openai')).toBeHidden();
    await open(page, 'api');
    await page.locator('#custom_model_id').fill('local-typical');
    await open(page, 'sampling');
    await expect(page.locator('#typical_p_counter_openai')).toHaveValue('0.625');
    await expect(page.locator('#top_k_openai')).toBeHidden();
    await expect.poll(() => state.saved?.oai_settings.custom_model).toBe('local-typical');
    await ready();
    await open(page, 'api');
    await page.locator('#api_button_openai').click();
    await open(page, 'sampling');
    await expect(page.locator('#typical_p_counter_openai')).toBeVisible();
    await expect(page.locator('#typical_p_counter_openai')).toHaveValue('0.625');
    await open(page, 'api');
    await page.locator('#chat_completion_source').selectOption('openai_responses');
    await page.locator('#openai_model_id').fill('gpt-6-astra');
    await open(page, 'sampling');
    await expect(page.locator('#temp_openai')).toBeHidden();
    await expect(page.locator('#typical_p_openai')).toBeHidden();
    await expect(page.locator('#sb-sampling-openai .sb-chat-sampling-empty')).toBeVisible();
    expect(errors).toEqual([]);
    expect(state.generationRequests).toEqual([]);
});

for (const [device, width, height] of [['phone', 393, 852], ['desktop', 1280, 900]]) {
    test(`NanoGPT partial Flash displays and formats basic sampling controls on ${device}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        const model = 'deepseek/deepseek-v4.1-flash';
        const { errors, state } = await fixture(page, {
            nanogpt_model: model, nanogpt_allowed_providers: [], nanogpt_ignored_providers: [],
            nanogpt_service_tier: '', temp_openai: 1, top_p_openai: 1,
        });
        await open(page, 'api');
        await page.locator('#api_button_openai').click();
        await expect.poll(() => state.statusSources.includes('nanogpt')).toBe(true);
        await expect(page.locator('#model_nanogpt_select option[value="openai/gpt-4o"]')).toBeAttached();
        await expect(page.locator('#model_nanogpt_select')).toHaveValue(model);
        await open(page, 'sampling');
        const drawer = page.locator('#sb-sampling-openai');
        const hint = drawer.locator('.sb-chat-sampling-empty');
        const formatted = await page.evaluate(async () => {
            const { createGenerationParameters, oai_settings } = await import('/scripts/openai.js');
            const { generate_data } = await createGenerationParameters(oai_settings, oai_settings.nanogpt_model, 'normal', [{ role: 'user', content: 'Hello' }]);
            return JSON.parse(JSON.stringify({
                model: generate_data.model, temperature: generate_data.temperature, top_p: generate_data.top_p, top_k: generate_data.top_k,
            }));
        });
        expect({ formatted, temperature: await drawer.locator('#temp_openai').isVisible(), topP: await drawer.locator('#top_p_openai').isVisible() })
            .toEqual({ formatted: { model, temperature: 1, top_p: 1 }, temperature: true, topP: true });
        await expect(hint).toBeVisible();
        await expect(hint).toHaveText('NanoGPT may adjust or skip these settings depending on the provider.');
        await expect(drawer.locator('#top_k_openai')).toBeHidden();
        await expect(drawer.locator('#claude_disable_temperature, #claude_disable_top_p').filter({ visible: true })).toHaveCount(0);
        for (const id of ['temp_openai', 'top_p_openai']) {
            const card = drawer.locator(`[data-sb-sampling-control="#${id}"]`);
            await expect(card).toBeVisible();
            const box = await card.boundingBox();
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
            expect(await card.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
            const slider = await card.locator('input[type=range]').boundingBox();
            const counter = await card.locator('input[type=number]').boundingBox();
            expect(slider.width).toBeGreaterThanOrEqual(90);
            expect(counter.width).toBeGreaterThanOrEqual(76);
            for (const area of [slider, counter]) {
                expect(area.x).toBeGreaterThanOrEqual(box.x - 1);
                expect(area.x + area.width).toBeLessThanOrEqual(box.x + box.width + 1);
            }
        }
        expect(errors).toEqual([]);
        expect(state.generationRequests).toEqual([]);
    });
}

async function connectLimits(page) {
    await open(page, 'api');
    await page.locator('#api_button_openai').click();
    await expect(page.locator('#model_nanogpt_select option[value="vendor/limits"]')).toBeAttached();
    await expect(page.locator('#model_nanogpt_select')).toHaveValue('vendor/limits');
    await open(page, 'sampling');
}

async function toggleDeepSeek(page, kind) {
    await open(page, 'api');
    const picker = `#sb-nanogpt_${kind}_providers-picker`;
    await page.locator(`${picker}-button`).click();
    await page.locator(`${picker} .sb-chat-picker-row`).filter({ hasText: /deepseek/i }).click();
    await page.getByRole('heading', { name: 'Connections', exact: true, level: 2 }).locator('..').click({ position: { x: 8, y: 8 } });
    await open(page, 'sampling');
}

test('NanoGPT provider changes restore projected sliders and saved model values after reload', async ({ page }) => {
    const { ready, state, errors } = await fixture(page, {
        nanogpt_model: 'vendor/limits', nanogpt_allowed_providers: [], nanogpt_ignored_providers: [],
        model_sampling_profiles_enabled: true, model_sampling_profiles: { 'nanogpt:vendor/limits': { temp_openai: 1.3, top_k_openai: 3 } },
        seed: 2,
    });
    await connectLimits(page);
    const drawer = page.locator('#sb-sampling-openai');
    const hint = drawer.locator('.sb-chat-sampling-empty');
    await expect(hint).toHaveText('No sampling controls are available for this selection.');
    await expect(drawer.locator('#temp_openai')).toBeHidden();
    await toggleDeepSeek(page, 'allowed');
    await expect(hint).toHaveText('Some settings depend on reasoning mode or other choices.');
    for (const [name, min, max, value] of [['temp', '0.13', '0.75', '0.75'], ['top_k', '0', '50', '10']]) {
        for (const suffix of ['', '_counter']) {
            const input = drawer.locator(`#${name}${suffix}_openai`);
            await expect(input).toBeVisible();
            await expect(input).toHaveAttribute('min', min);
            await expect(input).toHaveAttribute('max', max);
            await expect(input).toHaveValue(value);
        }
    }
    await expect(drawer.locator('#seed_openai')).toHaveValue('4');
    await expect.poll(() => state.saved?.oai_settings.nanogpt_allowed_providers).toEqual(['deepseek']);
    expect(state.saved.oai_settings).toMatchObject({ temp_openai: 1.3, top_k_openai: 3, seed: 2 });
    expect(state.saved.oai_settings).not.toHaveProperty('model_sampler_metadata');
    await ready();
    await connectLimits(page);
    await expect(drawer.locator('#temp_counter_openai')).toHaveValue('0.75');
    await expect(drawer.locator('#top_k_counter_openai')).toHaveValue('10');
    await drawer.locator('#top_k_counter_openai').fill('3');
    await drawer.locator('#top_k_counter_openai').press('Tab');
    await expect(drawer.locator('#top_k_openai')).toHaveValue('10');
    await expect(drawer.locator('#top_k_counter_openai')).toHaveValue('10');
    await drawer.locator('#seed_openai').fill('2');
    await drawer.locator('#seed_openai').press('Tab');
    await expect(drawer.locator('#seed_openai')).toHaveValue('4');
    await toggleDeepSeek(page, 'allowed');
    await expect(drawer.locator('#temp_openai')).toBeHidden();
    await expect(hint).toHaveText('No sampling controls are available for this selection.');
    await open(page, 'api');
    await page.locator('#model_nanogpt_select_results [data-model-id="vendor/all"]').click();
    await open(page, 'sampling');
    await expect(drawer.locator('#temp_counter_openai')).toHaveValue('1.3');
    await expect(drawer.locator('#top_k_counter_openai')).toHaveValue('3');
    await expect(drawer.locator('#seed_openai')).toHaveValue('2');
    await expect(hint).toHaveCount(0);
    await toggleDeepSeek(page, 'ignored');
    await expect(drawer.locator('#top_k_openai')).toBeHidden();
    await expect(drawer.locator('#seed_openai')).toBeHidden();
    await expect(hint).toHaveText('NanoGPT may adjust or skip these settings depending on the provider.');
    await open(page, 'api');
    await page.locator('#chat_completion_source').selectOption('custom');
    await open(page, 'sampling');
    await expect(hint).toHaveCount(0);
    await expect(drawer.locator('#temp_openai')).toHaveAttribute('max', '2');
    expect(errors).toEqual([]);
    expect(state.generationRequests).toEqual([]);
});

function tierModel(id, supported_parameters) {
    return { id, subscription: { included: false }, supported_service_tiers: ['priority'],
        sampling_parameters: { scope: 'automatic_routes', status: 'declared', supported_parameters } };
}

test('NanoGPT key rotation accepts the reconnect and isolates a late cold tier response', async ({ page }) => {
    const { state, errors } = await fixture(page, {
        nanogpt_model: 'vendor/limits', nanogpt_allowed_providers: [], nanogpt_ignored_providers: [],
        nanogpt_service_tier: '', temp_openai: 0.7, top_k_openai: 25, top_p_openai: 0.9,
    });
    await connectLimits(page);
    const drawer = page.locator('#sb-sampling-openai');
    await expect(drawer.locator('.sb-chat-sampling-empty')).toHaveText('No sampling controls are available for this selection.');
    const initialLookups = state.statusSources.length;
    let cold;
    await page.route('**/api/backends/chat-completions/status', route => { cold = route; }, { times: 1 });
    await page.evaluate(async () => {
        const { createGenerationParameters, oai_settings } = await import('/scripts/openai.js');
        window.coldSamplerRequest = () => createGenerationParameters(
            { ...oai_settings, nanogpt_service_tier: 'priority' }, 'vendor/cold', 'normal', [],
        ).then(({ generate_data }) => JSON.parse(JSON.stringify(generate_data)));
        window.pendingSamplerResponse = window.coldSamplerRequest();
    });
    await expect.poll(() => Boolean(cold)).toBe(true);
    await page.evaluate(async () => {
        const { rotateSecret, SECRET_KEYS } = await import('/scripts/secrets.js');
        await rotateSecret(SECRET_KEYS.NANOGPT, 'key-b');
    });
    await expect(drawer.locator('#top_k_openai')).toBeVisible();
    await expect(drawer.locator('#temp_openai')).toBeHidden();
    await cold.fulfill({ json: { data: [tierModel('vendor/cold', ['temperature']), tierModel('vendor/limits', ['temperature'])] } });
    const pending = await page.evaluate(() => window.pendingSamplerResponse);
    expect(pending).toMatchObject({ temperature: 0.7, top_p: 0.9, service_tier: 'priority' });
    expect(pending).not.toHaveProperty('top_k');
    const next = await page.evaluate(() => window.coldSamplerRequest());
    expect(next).toMatchObject({ top_k: 25, service_tier: 'priority' });
    expect(next).not.toHaveProperty('temperature');
    expect(next).not.toHaveProperty('top_p');
    expect(state.statusSources).toHaveLength(initialLookups + 1);
    expect(errors).toEqual([]);
    expect(state.generationRequests).toEqual([]);
});
