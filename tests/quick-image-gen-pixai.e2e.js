/* global document, window */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari, applyIOSOnlyCss } from './ios-safari-emulation.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

test.setTimeout(120000);

const TSUBAKI_3 = '2024383379556065549';
const TSUBAKI_35 = '2084181602237314823';
const TSUBAKI_35_FLASH = '2088487252071792482';
const HARUKA = '1861558740588989558';
const LORA = '1234567890123456789';
const OTHER_LORA = '1234567890123456788';
const LORA_SETTING = `${LORA}:0.8, https://pixai.art/model/9876543210987654321/${OTHER_LORA}`;
const MEDIA_ID = '1943547603237249965';
const IMAGE_URL = 'https://images-ng.pixai.art/images/orig/0f6a0d1c-2a39-4f10-9b9e-4c3f1d2e5a7b';
const OFFSITE_URL = 'https://storage.example/pixai-result.png';
const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
};

// Steps sits in another settings tab; the provider decides whether its field is offered at all.
const stepsFieldShown = page => page.locator('#qig-steps').evaluate(input => input.closest('.qig-field')?.style.display !== 'none');

async function openPanel(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'extensions'));
    await page.waitForFunction(() => window.NeconyanExtensions && document.querySelector('#qig-settings'));
    await page.evaluate(() => window.NeconyanExtensions.focusUnit('Quick Image Gen'));
    await expect(page.locator('#qig-settings')).toBeVisible();
    if (!await page.locator('#qig-section-provider-content').isVisible()) await page.locator('#qig-tab-provider').click();
}

for (const [layout, phone] of [['desktop', false], ['phone', true]]) {
    test(`${layout} Quick Image Gen recovers a PixAI image with LoRAs and defaults to Tsubaki.3`, async ({ app }, info) => {
        const png = await readFile(new URL('../public/img/ai4.png', import.meta.url));
        const api = [];
        const images = [];
        const offsite = [];
        let polls = 0;
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(saved) {
            saved.extension_settings['quick-image-gen'] = {
                _syncCacheId: randomUUID(),
                provider: 'pixai', setupWizardSeen: true, useLastMessage: false, useLLMPrompt: false,
                twoStepPrompt: false, appendQuality: false, useSTStyle: false, useWorldInfo: false,
                reviewBeforeGenerate: false, autoInsert: false, batchCount: 1,
                pixaiKey: 'fixture-pixai-key', width: 832, height: 1216, seed: 77, negativePrompt: 'blurry',
            };
        } });
        if (phone) await installIPhoneSafari(account.context);
        await account.context.route('https://api.pixai.art/**', async route => {
            const request = route.request();
            if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
            const url = new URL(request.url());
            api.push({ method: request.method(), path: `${url.pathname}${url.search}`,
                authorization: request.headers().authorization, body: request.method() === 'POST' ? request.postDataJSON() : null });
            if (url.pathname === '/v2/image/create') {
                return route.fulfill({ status: 201, headers: CORS, json: { id: 'task-1', status: 'waiting', outputs: { mediaIds: [], mediaUrls: [] } } });
            }
            if (url.pathname === '/v2/task/task-1') {
                polls += 1;
                if (polls === 1) return route.fulfill({ status: 404, headers: CORS, json: { code: 'NOT_FOUND', status: 404, message: 'Task not found' } });
                if (polls === 2) return route.fulfill({ headers: CORS, json: { id: 'task-1', status: 'running' } });
                return route.fulfill({ headers: CORS, json: { id: 'task-1', status: 'completed', outputs: { seed: '77', mediaIds: [MEDIA_ID], mediaUrls: [OFFSITE_URL] } } });
            }
            if (url.pathname === '/v2/media/batch') {
                return route.fulfill({ headers: CORS, json: [{ id: MEDIA_ID, type: 'IMAGE', urls: [{ variant: 'PUBLIC', url: IMAGE_URL }] }] });
            }
            return route.fulfill({ status: 404, headers: CORS, json: { code: 'NOT_FOUND', status: 404, message: 'Unexpected path' } });
        });
        await account.context.route(OFFSITE_URL, route => {
            offsite.push(route.request().url());
            return route.abort();
        });
        await account.context.route('https://images-ng.pixai.art/**', async route => {
            images.push({ url: route.request().url(), authorization: route.request().headers().authorization });
            await route.fulfill({ headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body: png });
        });

        const page = await account.open({ workspace: false });
        if (phone) await applyIOSOnlyCss(page);
        await openPanel(page);
        const section = page.locator('#qig-pixai-settings');
        await expect(section).toBeVisible();
        await expect(page.locator('#qig-provider')).toHaveValue('pixai');
        await expect(section.locator('#qig-pixai-key')).toHaveAttribute('type', 'password');
        const model = section.locator('#qig-pixai-model');
        await expect(model).toHaveValue(TSUBAKI_3);
        await expect(model.locator('option').first()).toHaveText('Tsubaki.3 (default)');
        const mode = section.locator('#qig-pixai-mode');
        await expect(mode).toBeVisible();
        await expect(mode.locator('option')).toHaveCount(2);
        expect(await mode.locator('option').evaluateAll(options => options.map(option => option.value))).toEqual(['pro', 'ultra']);
        await expect(mode).toHaveValue('pro');
        await expect(section.locator('#qig-pixai-prompt-helper')).toHaveValue('disable');
        await expect(section.locator('#qig-pixai-custom-model')).toBeHidden();
        await expect.poll(() => stepsFieldShown(page)).toBe(false);

        await model.selectOption(HARUKA);
        await expect(mode).toBeHidden();
        await expect.poll(() => stepsFieldShown(page)).toBe(true);
        await model.selectOption('custom');
        await expect(section.locator('#qig-pixai-custom-model')).toBeVisible();
        await expect(section.locator('#qig-pixai-custom-model')).toHaveValue(HARUKA);
        await model.selectOption(TSUBAKI_35);
        await expect(mode).toBeVisible();
        await expect(mode.locator('option')).toHaveCount(2);
        await expect(mode).toHaveValue('pro');
        await expect(section.locator('#qig-pixai-custom-model')).toBeHidden();
        await model.selectOption(TSUBAKI_35_FLASH);
        await expect(mode).toBeHidden();
        await expect(page.locator('#qig-negative')).toBeDisabled();
        await expect(page.locator('#qig-negative')).toHaveValue('blurry');
        await expect(page.locator('#qig-negative-hint')).toContainText('PixAI has no negative prompt');
        await model.selectOption(TSUBAKI_3);
        await expect(section.locator('#qig-pixai-custom-model')).toBeHidden();
        await expect(mode).toBeVisible();
        await expect(mode).toHaveValue('pro');
        await expect(page.locator('#qig-negative')).toBeEnabled();
        await expect(page.locator('#qig-negative')).toHaveValue('blurry');
        await expect.poll(() => stepsFieldShown(page)).toBe(false);
        const sectionBox = await section.boundingBox();
        expect(sectionBox.x).toBeGreaterThanOrEqual(0);
        expect(sectionBox.x + sectionBox.width).toBeLessThanOrEqual(phone ? 394 : 1281);

        const loras = section.locator('#qig-pixai-loras');
        const addLora = section.locator('#qig-pixai-lora-add');
        await expect(loras.locator('.qig-lora-row')).toHaveCount(0);
        await addLora.click();
        const firstRow = loras.locator('.qig-lora-row').nth(0);
        await expect(firstRow.locator('[data-lora-field="version"]')).toHaveAttribute('aria-label', 'LoRA version link or ID');
        await expect(firstRow.locator('[data-lora-field="weight"]')).toHaveValue('1');
        await firstRow.locator('[data-lora-field="version"]').fill(LORA);
        await firstRow.locator('[data-lora-field="weight"]').fill('0.8');
        const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save')
            && response.ok() && response.request().postDataJSON()?.extension_settings?.['quick-image-gen']?.pixaiLoras === LORA_SETTING);
        await addLora.click();
        const secondRow = loras.locator('.qig-lora-row').nth(1);
        await secondRow.locator('[data-lora-field="version"]').fill(`https://pixai.art/model/9876543210987654321/${OTHER_LORA}`);
        await saved;
        const removed = page.waitForResponse(response => response.url().endsWith('/api/settings/save')
            && response.ok() && response.request().postDataJSON()?.extension_settings?.['quick-image-gen']?.pixaiLoras === `${LORA}:0.8`);
        await secondRow.locator('[data-lora-delete]').click();
        await expect(loras.locator('.qig-lora-row')).toHaveCount(1);
        await removed;
        const restored = page.waitForResponse(response => response.url().endsWith('/api/settings/save')
            && response.ok() && response.request().postDataJSON()?.extension_settings?.['quick-image-gen']?.pixaiLoras === LORA_SETTING);
        await addLora.click();
        await loras.locator('.qig-lora-row').nth(1).locator('[data-lora-field="version"]')
            .fill(`https://pixai.art/model/9876543210987654321/${OTHER_LORA}`);
        await restored;
        await page.locator('#qig-provider').selectOption('pollinations');
        await expect(section).toBeHidden();
        await page.locator('#qig-provider').selectOption('pixai');
        await expect(section).toBeVisible();
        await expect(loras.locator('.qig-lora-row')).toHaveCount(2);
        await expect(loras.locator('.qig-lora-row').nth(0).locator('[data-lora-field="version"]')).toHaveValue(LORA);
        await expect(loras.locator('.qig-lora-row').nth(0).locator('[data-lora-field="weight"]')).toHaveValue('0.8');
        await expect(loras.locator('.qig-lora-row').nth(1).locator('[data-lora-field="version"]'))
            .toHaveValue(`https://pixai.art/model/9876543210987654321/${OTHER_LORA}`);
        await info.attach(`${layout}-pixai-settings`, { body: await section.screenshot(), contentType: 'image/png' });

        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.durableFixtureAppReady === true);
        if (phone) await applyIOSOnlyCss(page);
        await openPanel(page);
        await expect(model).toHaveValue(TSUBAKI_3);
        await expect(loras.locator('.qig-lora-row')).toHaveCount(2);
        await expect(loras.locator('.qig-lora-row').nth(0).locator('[data-lora-field="version"]')).toHaveValue(LORA);
        await expect(loras.locator('.qig-lora-row').nth(0).locator('[data-lora-field="weight"]')).toHaveValue('0.8');
        await expect(loras.locator('.qig-lora-row').nth(1).locator('[data-lora-field="version"]'))
            .toHaveValue(`https://pixai.art/model/9876543210987654321/${OTHER_LORA}`);

        await page.locator('#qig-prompt').fill('A calico cat reading by a window.');
        await page.locator('#qig-generate-btn').click();
        await expect(page.locator('#qig-result-img')).toBeVisible({ timeout: 45000 });
        await expect.poll(() => page.locator('#qig-result-img').evaluate(img => img.complete && img.naturalWidth > 1)).toBe(true);

        const created = api.filter(call => call.path === '/v2/image/create');
        expect(created).toHaveLength(1);
        expect(created[0].body).toEqual({
            modelVersionId: TSUBAKI_3, prompt: expect.stringContaining('A calico cat reading by a window.'),
            negativePrompt: expect.stringContaining('blurry'), aspectRatio: '2:3', size: '1k', mode: 'pro',
            promptHelper: 'disable', batchSize: 1, seed: 77,
            loras: [{ modelId: LORA, weight: 0.8 }, { modelId: OTHER_LORA, weight: 1 }],
        });
        expect(api.map(call => call.path)).toEqual([
            '/v2/image/create', '/v2/task/task-1', '/v2/task/task-1', '/v2/task/task-1', `/v2/media/batch?ids=${MEDIA_ID}`,
        ]);
        expect(api.every(call => call.authorization === 'Bearer fixture-pixai-key')).toBe(true);
        expect(offsite).toEqual([]);
        expect(images.length).toBeGreaterThanOrEqual(1);
        expect(images.every(call => call.url === IMAGE_URL && call.authorization === undefined)).toBe(true);
        await info.attach(`${layout}-pixai-result`, { body: await page.screenshot(), contentType: 'image/png' });
    });

    test(`${layout} Quick Image Gen saves and sends a manual Nanobanana model name through a reverse proxy`, async ({ app }, info) => {
        const png = await readFile(new URL('../public/img/ai4.png', import.meta.url));
        const api = [];
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(saved) {
            saved.extension_settings['quick-image-gen'] = {
                _syncCacheId: randomUUID(),
                provider: 'nanobanana', setupWizardSeen: true, useLastMessage: false, useLLMPrompt: false,
                twoStepPrompt: false, appendQuality: false, useSTStyle: false, useWorldInfo: false,
                reviewBeforeGenerate: false, autoInsert: false, batchCount: 1,
                nanobananaProxyUrl: 'https://proxy.example.com', nanobananaProxyKey: 'proxy-key',
                nanobananaModel: 'gemini-3-pro-image', width: 512, height: 768,
            };
        } });
        if (phone) await installIPhoneSafari(account.context);
        const proxyHeaders = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'x-goog-api-key, content-type',
            'access-control-allow-methods': 'POST, OPTIONS' };
        await account.context.route('https://proxy.example.com/**', async route => {
            const request = route.request();
            if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: proxyHeaders });
            api.push({ url: request.url(), headers: request.headers(), body: request.postDataJSON() });
            return route.fulfill({ headers: { ...proxyHeaders, 'content-type': 'application/json' }, json: {
                candidates: [{ finishReason: 'STOP', content: { parts: [{ inlineData: {
                    mimeType: 'image/png', data: png.toString('base64'),
                } }] } }],
            } });
        });

        const page = await account.open({ workspace: false });
        if (phone) await applyIOSOnlyCss(page);
        await openPanel(page);
        const section = page.locator('#qig-nanobanana-settings');
        await expect(section).toBeVisible();
        const model = section.locator('#qig-nanobanana-model');
        const customWrap = section.locator('#qig-nanobanana-custom-model-wrap');
        const custom = section.locator('#qig-nanobanana-custom-model');
        const presetIds = await model.locator('option').evaluateAll(options => options.map(option => option.value));
        expect(presetIds).toEqual(['gemini-nano-banana-3', 'gemini-3-pro-image', 'gemini-3.1-flash-image',
            'gemini-2.5-flash-image', 'gemini-2.0-flash-exp', 'custom']);
        await expect(model).toHaveValue('gemini-3-pro-image');
        await expect(customWrap).toBeHidden();
        await expect(section).toContainText('Nano Banana 3 is the newest model');

        await model.selectOption('custom');
        await expect(custom).toBeVisible();
        const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save')
            && response.ok() && response.request().postDataJSON()?.extension_settings?.['quick-image-gen']?.nanobananaModel === 'proxy/vendor-custom-model');
        await custom.fill('proxy/vendor-custom-model');
        await saved;
        await page.locator('#qig-provider').selectOption('pollinations');
        await expect(section).toBeHidden();
        await page.locator('#qig-provider').selectOption('nanobanana');
        await expect(section).toBeVisible();
        await expect(model).toHaveValue('custom');
        await expect(custom).toBeVisible();
        await expect(custom).toHaveValue('proxy/vendor-custom-model');
        const sectionBox = await section.boundingBox();
        expect(sectionBox.x).toBeGreaterThanOrEqual(0);
        expect(sectionBox.x + sectionBox.width).toBeLessThanOrEqual(phone ? 394 : 1281);
        await info.attach(`${layout}-nanobanana-custom-settings`, { body: await section.screenshot(), contentType: 'image/png' });

        await page.locator('#qig-prompt').fill('A calico cat in a rainy alley.');
        await page.locator('#qig-generate-btn').click();
        await expect(page.locator('#qig-result-img')).toBeVisible({ timeout: 45000 });
        await expect.poll(() => page.locator('#qig-result-img').evaluate(img => img.complete && img.naturalWidth > 1)).toBe(true);
        expect(api).toHaveLength(1);
        expect(api[0].url).toBe('https://proxy.example.com/v1beta/models/proxy/vendor-custom-model:generateContent');
        expect(api[0].headers['x-goog-api-key']).toBe('proxy-key');
        expect(api[0].body.contents[0].parts[0].text).toContain('A calico cat in a rainy alley.');

        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.durableFixtureAppReady === true);
        if (phone) await applyIOSOnlyCss(page);
        await openPanel(page);
        await expect(section).toBeVisible();
        await expect(model).toHaveValue('custom');
        await expect(custom).toBeVisible();
        await expect(custom).toHaveValue('proxy/vendor-custom-model');
    });

    test(`${layout} Quick Image Gen edits a PixAI image with redraw, keeps the original and shows the edit controls`, async ({ app }, info) => {
        const png = await readFile(new URL('../public/img/ai4.png', import.meta.url));
        const editPng = await readFile(new URL('../public/img/neconyan-icon-512.png', import.meta.url));
        const uploadUrl = 'https://pixai-uploads.example.com/v1/objects/abc?X-Amz-Signature=SECRET&X-Amz-Credential=KEY';
        const externalId = '3f1c9a52-6a1e-4d0b-9c0a-2f0d5e7b1c33';
        const editMediaId = '1943547603237249966';
        const editImageUrl = 'https://images-ng.pixai.art/images/orig/edited-1';
        const batchMediaIds = ['1943547603237249967', '1943547603237249968'];
        const batchImageUrls = ['https://images-ng.pixai.art/images/orig/batch-1', 'https://images-ng.pixai.art/images/orig/batch-2'];
        const api = [];
        const uploads = [];
        const images = [];
        const offsite = [];
        const shotDir = process.env.QIG_EDIT_SCREENSHOTS || '';
        let createCalls = 0;
        const taskMedia = new Map([
            ['task-1', MEDIA_ID], ['task-2', editMediaId],
            ['task-3', batchMediaIds[0]], ['task-4', batchMediaIds[1]],
        ]);
        const mediaUrls = new Map([
            [MEDIA_ID, IMAGE_URL], [editMediaId, editImageUrl],
            [batchMediaIds[0], batchImageUrls[0]], [batchMediaIds[1], batchImageUrls[1]],
        ]);
        const account = await app.account({
            phone,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {},
            configureSettings(saved) {
                saved.accountStorage['neconyanToolTourInvite.quick-image-gen'] = 'seen';
                saved.extension_settings['quick-image-gen'] = {
                    _syncCacheId: randomUUID(), provider: 'pixai', setupWizardSeen: true,
                    useLastMessage: false, useLLMPrompt: false, twoStepPrompt: false, appendQuality: false,
                    useSTStyle: false, useWorldInfo: false, reviewBeforeGenerate: false, autoInsert: false,
                    batchCount: 1, pixaiKey: 'fixture-pixai-key', pixaiModel: TSUBAKI_35,
                    pixaiMode: 'ultra', pixaiPromptHelper: 'disable', width: 832, height: 1216,
                    seed: 77, negativePrompt: 'blurry',
                };
            },
        });
        if (phone) await installIPhoneSafari(account.context);
        const json = (route, status, body) => route.fulfill({ status, headers: CORS, json: body });
        const uploadCors = {
            ...CORS,
            'access-control-allow-methods': 'PUT, OPTIONS',
            'access-control-allow-headers': 'content-type',
        };
        await account.context.route('https://api.pixai.art/**', async route => {
            if (route.request().method() === 'OPTIONS') {
                return route.fulfill({ status: 204, headers: CORS });
            }
            const request = route.request();
            const url = new URL(request.url());
            const requestPath = `${url.pathname}${url.search}`;
            api.push({
                method: request.method(), path: requestPath,
                authorization: request.headers().authorization,
                body: request.method() === 'POST' ? request.postDataJSON() : null,
            });
            if (request.method() === 'GET' && url.pathname === '/v2/gen-task/inpaint/constraints') {
                return json(route, 200, {
                    modelPreset: 'v1',
                    constraints: { minWidth: 512, minHeight: 512, maxWidth: 2048, maxHeight: 2048, maxPixels: 4194304, dimensionStep: 32 },
                    sdeditPresets: { original: 'Original', creative: 'Creative' },
                    defaultSdeditPreset: 'original',
                });
            }
            if (request.method() === 'POST' && url.pathname === '/v2/image/create') {
                createCalls += 1;
                const id = createCalls === 1 ? 'task-1' : (createCalls === 2 ? 'task-3' : 'task-4');
                return json(route, 201, { id, status: 'waiting', outputs: { mediaIds: [], mediaUrls: [] } });
            }
            if (request.method() === 'POST' && url.pathname === '/v2/media/image/upload-url') {
                return json(route, 200, { uploadUrl, externalId });
            }
            if (request.method() === 'POST' && url.pathname === '/v2/media/image/register') {
                return json(route, 200, { id: MEDIA_ID, type: 'IMAGE', width: 512, height: 768, urls: [{ variant: 'PUBLIC', url: IMAGE_URL }] });
            }
            if (request.method() === 'POST' && url.pathname === '/v2/gen-task/inpaint') {
                return json(route, 201, { id: 'task-2', status: 'waiting', outputs: { mediaIds: [], mediaUrls: [] } });
            }
            if (request.method() === 'GET' && url.pathname.startsWith('/v2/task/')) {
                const id = url.pathname.slice('/v2/task/'.length);
                const mediaId = taskMedia.get(id);
                if (!mediaId) return json(route, 404, { code: 'NOT_FOUND' });
                return json(route, 200, {
                    id, status: 'completed',
                    outputs: { mediaIds: [mediaId], mediaUrls: [`https://storage.example/${mediaId}.png`] },
                });
            }
            if (request.method() === 'GET' && url.pathname === '/v2/media/batch') {
                const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean);
                return json(route, 200, ids.map(id => ({
                    id, type: 'IMAGE',
                    urls: [{ variant: 'PUBLIC', url: mediaUrls.get(id) || IMAGE_URL }],
                })));
            }
            return json(route, 404, { code: 'NOT_FOUND' });
        });
        await account.context.route('https://pixai-uploads.example.com/**', async route => {
            if (route.request().method() === 'OPTIONS') {
                return route.fulfill({ status: 204, headers: uploadCors });
            }
            const request = route.request();
            const body = request.postDataBuffer();
            uploads.push({
                method: request.method(), url: request.url(),
                authorization: request.headers().authorization,
                contentType: request.headers()['content-type'],
                bytes: body?.length || 0,
            });
            return route.fulfill({ status: 200, headers: uploadCors });
        });
        await account.context.route('https://storage.example/**', route => {
            offsite.push(route.request().url());
            return route.abort();
        });
        await account.context.route('https://images-ng.pixai.art/**', route => {
            const request = route.request();
            images.push({ url: request.url(), authorization: request.headers().authorization });
            const body = request.url() === IMAGE_URL ? png : editPng;
            return route.fulfill({ headers: CORS, contentType: 'image/png', body });
        });
        const page = await account.open({ workspace: false });
        if (phone) await applyIOSOnlyCss(page);
        await openPanel(page);
        const capture = async name => {
            await page.evaluate(() => document.querySelectorAll('#toast-container > *').forEach(node => node.remove()));
            const body = await page.screenshot({ animations: 'disabled' });
            await info.attach(`${layout}-${name}`, { body, contentType: 'image/png' });
            if (shotDir) {
                await mkdir(shotDir, { recursive: true });
                await writeFile(path.join(shotDir, `${layout}-${name}.png`), body);
            }
        };

        await expect(page.locator('#qig-pixai-reference-fields')).toBeVisible();
        await expect(page.locator('#qig-pixai-reference-label')).toHaveText('Reference Images (up to 3)');
        await expect(page.locator('#qig-pixai-ref-btn')).toBeVisible();
        await expect(page.locator('#qig-pixai-ref-url')).toBeVisible();

        await page.locator('#qig-prompt').fill('A calico cat reading by a window.');
        await page.locator('#qig-generate-btn').click();
        await expect(page.locator('#qig-result-img')).toBeVisible({ timeout: 45000 });
        await expect.poll(() => page.locator('#qig-result-img').evaluate(img => img.complete && img.naturalWidth > 1)).toBe(true);
        const originalResultSrc = await page.locator('#qig-result-img').evaluate(img => img.src);
        for (const selector of [
            '#qig-insert-btn', '#qig-regenerate-btn', '#qig-use-as-ref', '#qig-edit-with-pixai',
            '#qig-background-btn', '#qig-gallery-btn', '#qig-download-btn', '#qig-close-popup', '#qig-toggle-prompt-editor',
        ]) {
            await expect(page.locator(selector)).toBeVisible();
        }
        await capture('pixai-edit-result-original');

        await page.locator('#qig-edit-with-pixai').click();
        const dialog = page.locator('#qig-pixai-edit-popup');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('Edit with PixAI');
        const tabs = dialog.locator('.qig-pixai-edit-tab');
        await expect(tabs).toHaveCount(4);
        const tabLabels = { redraw: 'Redraw', inpaint: 'Repaint an area', outpaint: 'Extend picture', toolbox: 'Toolbox edit' };
        for (const [kind, label] of Object.entries(tabLabels)) {
            const tab = dialog.locator(`.qig-pixai-edit-tab[data-kind="${kind}"]`);
            await expect(tab).toHaveText(label);
            await tab.click();
            await expect(tab).toHaveAttribute('aria-pressed', 'true');
            await expect(dialog.locator(`.qig-pixai-edit-panel[data-panel="${kind}"]`)).toBeVisible();
        }
        await dialog.locator('.qig-pixai-edit-tab[data-kind="toolbox"]').click();
        await expect(dialog.locator('#qig-pixai-edit-tool')).toBeEnabled();
        await dialog.locator('.qig-pixai-edit-tab[data-kind="redraw"]').click();
        const runButton = dialog.locator('.qig-pixai-edit-run');
        await expect(runButton).toBeEnabled({ timeout: 15000 });

        if (phone) {
            const targets = await page.evaluate(() => {
                const selectors = ['.qig-pixai-edit-tab', '.qig-pixai-edit-run', '.qig-pixai-edit-cancel', '#qig-pixai-edit-prompt'];
                return selectors.map(selector => Math.min(...[...document.querySelectorAll(selector)].map(node => Math.round(node.getBoundingClientRect().height))));
            });
            expect(targets.every(height => height >= 44)).toBe(true);
            const fits = await page.evaluate(() => {
                const rect = document.querySelector('#qig-pixai-edit-popup').getBoundingClientRect();
                return rect.left >= -1 && rect.right <= window.innerWidth + 1;
            });
            expect(fits).toBe(true);
        }

        const readAccentStyles = () => page.evaluate(() => {
            const run = document.querySelector('.qig-pixai-edit-run');
            const tab = document.querySelector('.qig-pixai-edit-tab[aria-pressed="true"]');
            const style = node => ({
                background: window.getComputedStyle(node).backgroundColor,
                color: window.getComputedStyle(node).color,
                border: window.getComputedStyle(node).borderColor,
            });
            return { run: style(run), tab: style(tab) };
        });
        const applyAccentProfile = async label => {
            await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${label} accent profile"]`).evaluate(node => node.click());
            await expect(page.locator('html')).toHaveAttribute('data-neconyan-accent', 'custom');
            await settleCssTransitions(page);
        };
        const defaultAccent = await readAccentStyles();
        await applyAccentProfile('Mint Glass');
        await expect.poll(async () => (await readAccentStyles()).tab.border).not.toBe(defaultAccent.tab.border);
        const paleAccent = await readAccentStyles();
        await applyAccentProfile('Plum Wine');
        await expect.poll(async () => (await readAccentStyles()).tab.border).not.toBe(paleAccent.tab.border);
        const darkAccent = await readAccentStyles();
        expect(paleAccent.run.background).not.toBe(defaultAccent.run.background);
        expect(darkAccent.run.background).not.toBe(paleAccent.run.background);
        expect([paleAccent, darkAccent].every(sample => sample.run.background !== 'rgba(0, 0, 0, 0)' && sample.run.color !== sample.run.background)).toBe(true);
        const inlineHex = await dialog.evaluate(node => [...node.querySelectorAll('button')].some(button => /#[0-9a-f]{3,8}/i.test(button.getAttribute('style') || '')));
        expect(inlineHex).toBe(false);
        await page.evaluate(() => {
            const preset = document.querySelector('.sb-accent-preset[data-accent="calico"], .sb-accent-preset[data-accent="default"]');
            preset?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        });
        await settleCssTransitions(page);

        await dialog.locator('#qig-pixai-edit-prompt').fill('A brighter lantern by the window.');
        await capture('pixai-edit-dialog');
        await runButton.click();
        await expect(page.locator('#qig-result-img')).toBeVisible({ timeout: 45000 });
        await expect.poll(async () => page.locator('#qig-result-img').evaluate(img => img.complete && img.naturalWidth > 1 ? img.src : ''), { timeout: 45000 })
            .not.toBe(originalResultSrc);
        await expect(page.locator('#qig-popup')).toContainText('Generated Image');
        await capture('pixai-edit-result-new');

        const creates = api.filter(call => call.method === 'POST' && call.path === '/v2/image/create');
        expect(creates).toHaveLength(1);
        expect(creates[0].body).toMatchObject({ modelVersionId: TSUBAKI_35, prompt: expect.stringContaining('A calico cat reading by a window.'), mode: 'ultra' });
        const edits = api.filter(call => call.method === 'POST' && call.path === '/v2/gen-task/inpaint');
        expect(edits).toHaveLength(1);
        expect(edits[0].authorization).toBe('Bearer fixture-pixai-key');
        expect(edits[0].body).toMatchObject({
            modelPreset: 'v1', fillType: 'inpaint', baseImageMediaId: MEDIA_ID,
            prompt: expect.stringContaining('A brighter lantern by the window.'),
            promptHelper: 'disable', strength: 0.6, sdeditPreset: 'original',
        });
        const ticketLookups = api.filter(call => call.method === 'POST' && call.path === '/v2/media/image/upload-url');
        expect(ticketLookups).toHaveLength(1);
        expect(ticketLookups[0].authorization).toBe('Bearer fixture-pixai-key');
        expect(ticketLookups[0].body).toBeTruthy();
        const registrations = api.filter(call => call.method === 'POST' && call.path === '/v2/media/image/register');
        expect(registrations).toHaveLength(1);
        expect(registrations[0].authorization).toBe('Bearer fixture-pixai-key');
        expect(registrations[0].body).toEqual(expect.objectContaining({ externalId }));
        expect(uploads).toHaveLength(1);
        expect(uploads[0].method).toBe('PUT');
        expect(uploads[0].authorization).toBeUndefined();
        expect(uploads[0].contentType).toBe('image/png');
        expect(uploads[0].bytes).toBeGreaterThan(100);
        const constraintLookups = api.filter(call => call.method === 'GET' && call.path.startsWith('/v2/gen-task/inpaint/constraints'));
        expect(constraintLookups).toHaveLength(1);
        expect(constraintLookups[0].path).toBe('/v2/gen-task/inpaint/constraints?modelPreset=v1');
        expect(api.some(call => call.method === 'GET' && call.path === `/v2/media/batch?ids=${editMediaId}`)).toBe(true);
        expect(offsite).toEqual([]);
        expect(images.every(entry => !entry.authorization)).toBe(true);

        await page.locator('#qig-gallery-btn').click();
        const gallery = page.locator('#qig-gallery-popup');
        await expect(gallery).toBeVisible();
        await expect(page.locator('#qig-gallery-count')).toContainText('Gallery (2)');
        await expect(gallery.locator('.qig-gallery-tile')).toHaveCount(2);
        await expect(page.locator('#qig-gallery-grid')).toContainText('A calico cat reading by a window.');
        await expect(page.locator('#qig-gallery-grid')).toContainText('A brighter lantern by the window.');
        const gallerySrcs = await page.locator('#qig-gallery-grid img').evaluateAll(nodes => nodes.map(node => node.src));
        expect(new Set(gallerySrcs).size).toBe(2);
        await capture('pixai-edit-gallery-original-preserved');
        await gallery.locator('.qig-close-btn').click();
        await expect(gallery).toBeHidden();

        if (!await page.locator('#qig-section-provider-content').isVisible()) await page.locator('#qig-tab-provider').click();
        await expect(page.locator('#qig-pixai-reference-fields')).toBeVisible();
        await page.locator('#qig-pixai-ref-url').fill(IMAGE_URL);
        await page.locator('#qig-pixai-ref-url').press('Enter');
        await expect(page.locator('#qig-pixai-refs img')).toHaveCount(1);
        await page.evaluate(async () => {
            const { extension_settings } = await import('/scripts/extensions.js');
            extension_settings['quick-image-gen'].batchCount = 2;
        });
        await page.locator('#qig-prompt').fill('Two harbour lanterns.');
        await page.locator('#qig-generate-btn').click();
        const batch = page.locator('#qig-batch-popup');
        await expect(batch).toBeVisible({ timeout: 45000 });
        await expect(page.locator('#qig-batch-img')).toBeVisible();
        await expect.poll(() => page.locator('#qig-batch-img').evaluate(img => img.complete && img.naturalWidth > 1)).toBe(true);
        for (const selector of [
            '#qig-batch-prev', '#qig-batch-next', '#qig-batch-toggle-prompt-editor', '#qig-batch-insert',
            '#qig-batch-insert-all', '#qig-batch-regenerate', '#qig-batch-use-as-ref', '#qig-batch-edit-with-pixai',
            '#qig-batch-background', '#qig-batch-gallery', '#qig-batch-download', '#qig-batch-save-all', '#qig-batch-close',
        ]) {
            await expect(page.locator(selector)).toHaveCount(1);
        }
        await expect(page.locator('#qig-batch-edit-with-pixai')).toBeVisible();
        await expect(page.locator('#qig-batch-counter')).toBeVisible();
        await capture('pixai-edit-batch-controls');
        await page.locator('#qig-batch-close').click();
        await expect(batch).toBeHidden();
    });
}
