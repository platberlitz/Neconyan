/* global document, window */
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari, applyIOSOnlyCss } from './ios-safari-emulation.js';

test.setTimeout(120000);

const MODEL = 'wai-illustrious-sdxl';
const PROMPT = 'A calico cat reading by a window.';
const NEGATIVE = 'blurry, watermark';
const DEFAULT_HINT = 'Things to avoid in the image, for example bad hands, blur, watermarks.';
const NANOGPT_NOTE = 'NanoGPT has no negative prompt, so QIG leaves it out. Describe what you want in the positive prompt instead.';
const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
};

for (const [layout, phone] of [['desktop', false], ['phone', true]]) {
    test(`${layout} Quick Image Gen leaves the negative prompt out of NanoGPT requests`, async ({ app }, info) => {
        const png = await readFile(new URL('../public/img/ai4.png', import.meta.url));
        const generations = [];
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(saved) {
            saved.extension_settings['quick-image-gen'] = {
                _syncCacheId: randomUUID(),
                provider: 'nanogpt', setupWizardSeen: true, useLastMessage: false, useLLMPrompt: false,
                twoStepPrompt: false, appendQuality: false, useSTStyle: false, useWorldInfo: false,
                reviewBeforeGenerate: true, autoInsert: false, batchCount: 1,
                nanogptKey: 'fixture-nanogpt-key', nanogptModel: MODEL, width: 832, height: 1216, seed: 77,
                negativePrompt: NEGATIVE,
            };
        } });
        if (phone) await installIPhoneSafari(account.context);
        await account.context.route('https://nano-gpt.com/**', async route => {
            const request = route.request();
            if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
            const url = new URL(request.url());
            if (url.pathname === `/api/v1/images/models/${MODEL}/endpoints`) {
                return route.fulfill({ headers: CORS, json: { endpoints: [{ supported_parameters: { seed: true } }] } });
            }
            if (url.pathname === '/api/v1/images' && request.method() === 'POST') {
                generations.push(request.postDataJSON());
                return route.fulfill({ headers: CORS, json: { data: [{ b64_json: png.toString('base64') }] } });
            }
            return route.fulfill({ status: 404, headers: CORS, json: { error: 'Unexpected path' } });
        });

        const page = await account.open({ workspace: false });
        await page.evaluate(() => window.NeconyanShell.openTab('right', 'extensions'));
        await page.waitForFunction(() => window.NeconyanExtensions && document.querySelector('#qig-settings'));
        if (phone) await applyIOSOnlyCss(page);
        await page.evaluate(() => window.NeconyanExtensions.focusUnit('Quick Image Gen'));
        await expect(page.locator('#qig-settings')).toBeVisible();

        if (!await page.locator('#qig-section-create-content').isVisible()) await page.locator('#qig-tab-prompting').click();
        if (!await page.locator('#qig-prompt-advanced-content').isVisible()) await page.locator('#qig-prompt-advanced-toggle').click();
        const negative = page.locator('#qig-negative');
        await expect(negative).toBeVisible();
        // The saved text stays so it comes back for providers that use it.
        await expect(negative).toHaveValue(NEGATIVE);
        await expect(negative).toBeDisabled();
        await expect(page.locator('#qig-negative-hint')).toHaveText(NANOGPT_NOTE);
        await negative.scrollIntoViewIfNeeded();
        await info.attach(`${layout}-nanogpt-negative-setting`, { body: await page.screenshot(), contentType: 'image/png' });

        await page.locator('#qig-prompt').fill(PROMPT);
        await page.locator('#qig-generate-btn').click();
        const reviewNegative = page.locator('#qig-review-negative');
        await expect(reviewNegative).toBeVisible({ timeout: 30000 });
        await expect(reviewNegative).toBeDisabled();
        await expect(reviewNegative).toHaveValue('');
        await expect(page.locator('#qig-review-negative-note')).toHaveText(NANOGPT_NOTE);
        await info.attach(`${layout}-nanogpt-negative-review`, { body: await page.screenshot(), contentType: 'image/png' });
        await page.locator('#qig-review-primary').click();

        await expect(page.locator('#qig-result-img')).toBeVisible({ timeout: 45000 });
        expect(generations).toHaveLength(1);
        expect(generations[0]).toMatchObject({ model: MODEL, prompt: PROMPT, n: 1, seed: 77 });
        expect(generations[0]).not.toHaveProperty('negative_prompt');
        expect(JSON.stringify(generations[0])).not.toMatch(/blurry|watermark|Avoid/);
        await expect(page.locator('#qig-preview-negative')).toBeDisabled();
        await expect(page.locator('#qig-preview-negative')).toHaveAttribute('title', NANOGPT_NOTE);
        await info.attach(`${layout}-nanogpt-negative-result`, { body: await page.screenshot(), contentType: 'image/png' });
        await page.locator('#qig-close-popup').click();
        await expect(page.locator('#qig-popup')).toBeHidden();

        if (!await page.locator('#qig-section-provider-content').isVisible()) await page.locator('#qig-tab-provider').click();
        await page.locator('#qig-provider').selectOption('pollinations');
        await page.locator('#qig-tab-prompting').click();
        await expect(negative).toBeEnabled();
        await expect(negative).toHaveValue(NEGATIVE);
        await expect(page.locator('#qig-negative-hint')).toHaveText(DEFAULT_HINT);
    });
}
