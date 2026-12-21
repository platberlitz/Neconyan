import http from 'node:http';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';

// Drives the real Workshop UI through real /api/boxes-and-kitties/workshop,
// /workshop/preview, /workshop/generate and /workshop/jobs routes against local
// fake Text AI (/v1/chat/completions) and A1111 (/sdapi/v1/txt2img) endpoints.

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const CUE = 'completely sfw, wearing {{user}} scarf, long wool coat';
const DRAFT_POSITIVE = 'heavy wool coat buttoned to the throat, scarf, high-collared shirt and dark trousers';
const DRAFT_NEGATIVE = 'cleavage, bare midriff';

async function startFakeProviders() {
    const textCalls = [];
    const imageCalls = [];
    let failDraft = false;
    let holdDraft = null;

    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        if (req.url === '/v1/chat/completions') {
            textCalls.push(body);
            if (holdDraft) await holdDraft;
            if (failDraft) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'Synthetic drafter outage' } }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                choices: [{
                    message: {
                        content: JSON.stringify({ positive: DRAFT_POSITIVE, negative: DRAFT_NEGATIVE }),
                    },
                }],
            }));
            return;
        }
        if (req.url === '/sdapi/v1/txt2img' || req.url === '/sdapi/v1/img2img') {
            imageCalls.push({ url: req.url, ...body });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ images: [PNG_BASE64] }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    return {
        url: `http://127.0.0.1:${port}`,
        textCalls,
        imageCalls,
        setFailDraft(next) { failDraft = next; },
        holdNextDraft() {
            let release;
            holdDraft = new Promise(resolve => { release = resolve; });
            return () => { holdDraft = null; release(); };
        },
        close: () => new Promise(resolve => server.close(resolve)),
    };
}

function configureDraftSettings(saved, providerUrl, { withProfile = true, customStops = '[]' } = {}) {
    saved.power_user = {
        ...(saved.power_user || {}),
        custom_stopping_strings: customStops,
        custom_stopping_strings_macro: true,
    };
    saved.extension_settings = {
        ...(saved.extension_settings || {}),
        connectionManager: {
            profiles: withProfile ? [{
                id: 'image-text-ai',
                name: 'Image Text AI',
                mode: 'cc',
                api: 'custom',
                'api-url': `${providerUrl}/v1`,
                model: 'mock-drafter',
            }] : [],
        },
        'quick-image-gen': {
            enabled: true,
            provider: 'local',
            localType: 'a1111',
            localUrl: providerUrl,
            negativePrompt: 'QIG-NEGATIVE-SENTINEL',
            llmOverrideEnabled: withProfile,
            llmOverrideProfileId: withProfile ? 'image-text-ai' : '',
            llmOverrideMaxTokens: 4000,
        },
    };
}

async function openWorkshopPerson(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-workshop-open`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-workshop .bk-ws-row`).first()).toBeVisible({ timeout: 20000 });
    await press(page, page.locator(`${ROOT} .bk-workshop .bk-ws-row`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-workshop .bk-ws-person`)).toBeVisible({ timeout: 20000 });
}

for (const phone of [true, false]) {
    test(`real Workshop draft flow works end-to-end on ${phone ? 'phone' : 'desktop'}`, async ({ app }, info) => {
        test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Needs NECONYAN_CONVERSATION_TEST_DISPOSABLE=1');
        const providers = await startFakeProviders();
        try {
            const { page } = await openAccount(app, {
                phone,
                configureSettings: saved => configureDraftSettings(saved, providers.url, { customStops: '["{{user}}:"]' }),
            });
            await openMode(page);
            await openWorkshopPerson(page, phone);
            const workshop = page.locator(`${ROOT} .bk-workshop`);
            await workshop.locator('.bk-ws-details').fill(CUE);

            // 1. Direct: zero Text AI requests, 1 image request.
            await workshop.locator('.bk-ws-prompt-mode').selectOption('direct');
            await press(page, workshop.locator('.bk-ws-base'), phone);
            await expect.poll(() => providers.imageCalls.length, { timeout: 15000 }).toBe(1);
            expect(providers.textCalls.length).toBe(0);

            // 2. Review cancel: visible progress while drafting, 1 Text AI draft call, zero extra image calls.
            const releaseDraft = providers.holdNextDraft();
            await workshop.locator('.bk-ws-prompt-mode').selectOption('review');
            await press(page, workshop.locator('.bk-ws-base'), phone);
            await expect(workshop.locator('.bk-ws-action-note[role="status"]')).toContainText('Drafting prompts...', { timeout: 10000 });
            releaseDraft();
            const review = page.locator('#bk-prompt-review');
            await expect(review).toBeVisible({ timeout: 15000 });
            expect(providers.textCalls.length).toBe(1);
            expect(providers.textCalls[0].max_tokens).toBe(16384);
            expect(providers.textCalls[0].stop || []).toEqual([]);
            const sentPrompt = JSON.stringify(providers.textCalls[0].messages);
            expect(sentPrompt).toContain(CUE);
            expect(sentPrompt).toContain('safe-for-work or fully clothed');
            await press(page, page.locator('.popup:has(#bk-prompt-review) .popup-button-cancel'), phone);
            await expect(workshop.locator('.bk-ws-action-note')).toContainText('Cancelled. Nothing was drawn.');
            await expect(workshop.locator('.bk-announce')).toContainText('Cancelled. Nothing was drawn.');
            expect(providers.imageCalls.length).toBe(1);

            // 3. Review edit + approve: edited text reaches the image provider verbatim.
            await press(page, workshop.locator('.bk-ws-base'), phone);
            await expect(review).toBeVisible({ timeout: 15000 });
            const editedPrompt = `${await review.locator('.bk-prompt-text').first().inputValue()} copper lantern`;
            await review.locator('.bk-prompt-text').first().fill(editedPrompt);
            await press(page, page.locator('.popup:has(#bk-prompt-review) .popup-button-ok'), phone);
            await expect.poll(() => providers.imageCalls.length, { timeout: 15000 }).toBe(2);
            expect(providers.imageCalls[1].prompt).toContain('copper lantern');
            expect(providers.imageCalls[1].negative_prompt).toContain('QIG-NEGATIVE-SENTINEL');

            // 4. Automatic draft batch: 1 Text AI call for multiple expressions, no popup, image requests follow.
            const beforeAutoText = providers.textCalls.length;
            const beforeAutoImg = providers.imageCalls.length;
            await workshop.locator('.bk-ws-prompt-mode').selectOption('auto');
            const batchBtn = workshop.locator('.bk-ws-batch-go');
            const batchCount = Number((await batchBtn.innerText()).match(/\((\d+)\)/)?.[1] || 0);
            expect(batchCount).toBeGreaterThan(1);
            await press(page, batchBtn, phone);
            await expect.poll(() => providers.imageCalls.length, { timeout: 20000 }).toBe(beforeAutoImg + batchCount);
            expect(providers.textCalls.length).toBe(beforeAutoText + 1);
            await expect(review).toBeHidden();

            // 5. Forced failure: visible role="alert" error, zero extra image requests.
            providers.setFailDraft(true);
            const beforeFailImg = providers.imageCalls.length;
            await press(page, workshop.locator('.bk-ws-base'), phone);
            const alert = workshop.locator('.bk-ws-action-error[role="alert"]');
            await expect(alert).toBeVisible({ timeout: 15000 });
            await expect(alert).toContainText(/nothing was drawn/i);
            await expect(workshop.locator('.bk-announce')).toContainText(/nothing was drawn/i);
            expect(providers.imageCalls.length).toBe(beforeFailImg);
            expect(await layoutProblems(page, `${ROOT} .bk-workshop`)).toEqual([]);
            await screenshot(page, info, `ws-draft-real-error-${phone ? 'phone' : 'desktop'}`);
        } finally {
            await providers.close();
        }
    });
}

test('missing image Text AI configuration is visibly explained in Workshop Library', async ({ app }) => {
    test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Needs NECONYAN_CONVERSATION_TEST_DISPOSABLE=1');
    const providers = await startFakeProviders();
    try {
        const { page } = await openAccount(app, {
            phone: true,
            configureSettings: saved => configureDraftSettings(saved, providers.url, { withProfile: false }),
        });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-workshop-open`).first(), true);
        const workshop = page.locator(`${ROOT} .bk-workshop`);
        await expect(workshop).toBeVisible({ timeout: 20000 });
        await expect(workshop).toContainText('Use separate AI for image prompts');
        await expect(workshop).toContainText('Connection Profile');
        await press(page, workshop.locator('.bk-ws-row').first(), true);
        await expect(workshop.locator('.bk-ws-prompt-mode option[value="auto"]')).toBeDisabled();
        await expect(workshop.locator('.bk-ws-prompt-mode option[value="review"]')).toBeDisabled();
    } finally {
        await providers.close();
    }
});
