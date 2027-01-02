import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, chooseBest, currentTurnNumber, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { enableBkLiveChoices } from './boxes-and-kitties-live-choices-e2e-adapter.js';

// Storyteller connection defaults, honest fallback notices, Table Studio picker,
// and a live mock-provider Crown of Thistles turn with reasoning-trace stripping
// and the 16,384+ output token floor.

test.describe.configure({ mode: 'serial' });

const THINKING_MARKER = 'SECRET_REASONING_TRACE_NEVER_VISIBLE';
const LONG_THINKING = `${THINKING_MARKER} weigh the hedge-court stakes carefully. `.repeat(120);
const OPENING_LINE = 'Thistle crowns rattle along the moonlit hedge-wall while the steward waits for your word.';
const TURN_LINE = 'The garden lanterns dip toward the flagstones as the court weighs the consequence of your move.';

function createReasoningMockReply(seenRequests) {
    return body => {
        seenRequests.push({ max_tokens: body.max_tokens, model: body.model });
        const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
        let visible;
        if (/Open the story\./.test(prompt)) {
            visible = `${OPENING_LINE} Pippa Briar catches the scent of cut briar and cold rain as the gate clicks shut behind her.`;
        } else if (/Narrate this turn:/.test(prompt)) {
            visible = `${TURN_LINE} The thorn-crowned banner snaps in the gust while a whisper passes down the stone gallery.`;
        } else if (/scene plan|beat/i.test(prompt) && /bullet/i.test(prompt)) {
            visible = '- The steward lifts his lantern along the hedge-wall.\n- Your decision lands across the court.\n- The next move opens before you.';
        } else {
            visible = '{}';
        }
        return {
            id: `bk-story-${seenRequests.length}`,
            object: 'chat.completion',
            model: body.model || 'mewmory-writer',
            choices: [{
                index: 0,
                message: {
                    role: 'assistant',
                    content: `<think>${LONG_THINKING}</think>${visible}`,
                    reasoning_content: LONG_THINKING,
                },
                finish_reason: 'stop',
            }],
        };
    };
}

function savedSettings(page) {
    return page.evaluate(async () => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        return createApi().settings();
    });
}

async function startCrownOfThistles(page, { phone, name = 'Pippa Briar', onGmStep = null, beforeBegin = null }) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    const crownPick = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-scenario-id='crown-of-thistles'] .bk-scn-pick`);
    await crownPick.scrollIntoViewIfNeeded();
    await press(page, crownPick, phone);
    await expect(crownPick).toHaveAttribute('aria-checked', 'true');
    if (onGmStep) {
        await goToSetupStep(page, 'gm', phone);
        await onGmStep();
    }
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill(name);
    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    const begin = page.locator(`${ROOT} .bk-begin`);
    await expect(begin).toBeEnabled();
    if (beforeBegin) await beforeBegin();
    await press(page, begin, phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);
}

for (const device of ['phone', 'desktop']) {
    test(`storyteller picker and honest fallback notice on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, {
            phone,
            configureSettings: saved => {
                saved.main_api = 'openai';
                saved.oai_settings = {
                    ...saved.oai_settings,
                    chat_completion_source: 'custom',
                    custom_url: '',
                    custom_model: '',
                };
            },
        });
        await openMode(page);

        await startCrownOfThistles(page, {
            phone,
            onGmStep: async () => {
                const picker = page.locator('#bk-setup-storyteller');
                await picker.scrollIntoViewIfNeeded();
                await expect(picker).toBeVisible();
                await expect(picker).toHaveValue('active');
                expect(await layoutProblems(page)).toEqual([]);
                await screenshot(page, info, `storyteller-setup-${device}`);
            },
        });

        // With no model connected, the table shows an honest fallback notice instead of silent template prose.
        const notice = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`);
        await expect(notice).toBeVisible({ timeout: 15000 });
        await expect(notice).toHaveAttribute('data-bk-notice', 'no_connection');
        await expect(notice).toContainText('house template');
        await expect(notice.locator('.bk-storyteller-settings')).toBeVisible();
        await expect(notice.locator('.bk-storyteller-connect')).toBeVisible();
        expect(await layoutProblems(page)).toEqual([]);
        await notice.scrollIntoViewIfNeeded();
        await screenshot(page, info, `storyteller-fallback-${device}`);

        // Clicking Storyteller model jumps straight to Table Studio with the Storyteller group focused.
        await press(page, notice.locator('.bk-storyteller-settings'), phone);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 15000 });
        const studioPicker = page.locator('#bk-studio-storyteller');
        await expect(studioPicker).toBeVisible();
        await expect(studioPicker).toHaveValue('active');

        // Step concurrency defaults to parallel and persists single-slot when toggled.
        const concurrencyPicker = page.locator('#bk-studio-concurrency');
        await expect(concurrencyPicker).toBeVisible();
        await expect(concurrencyPicker).toHaveValue('parallel');
        await concurrencyPicker.selectOption('single-slot');
        await expect.poll(async () => (await savedSettings(page))?.values?.concurrency).toBe('single-slot');

        // Switching to Offline preview saves { kind: 'none' } and updates the notice on the next turn.
        await studioPicker.selectOption('none');
        await expect.poll(async () => (await savedSettings(page))?.values?.narrator?.kind).toBe('none');
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator(`${ROOT} section[data-bk-group='storyteller']`).scrollIntoViewIfNeeded();
        await screenshot(page, info, `storyteller-studio-${device}`);

        await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 15000 });
        await waitForChoices(page);

        const beforeTurn = await currentTurnNumber(page);
        await chooseBest(page, phone);
        await expect.poll(async () => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(beforeTurn);
        await waitForChoices(page);
        await expect(notice).toBeVisible();
        await expect(notice).toHaveAttribute('data-bk-notice', 'offline_mode');
        await expect(notice).toContainText('Offline preview is on');
    });

    test(`live mock Crown of Thistles story turn with reasoning trace and 16k token floor on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        const seenRequests = [];

        app.provider.mode.reply = createReasoningMockReply(seenRequests);

        try {
            enableBkLiveChoices(app.provider);
            const account = await app.account({
                phone,
                seedConversation: false,
                activeConnection: true,
                configureSettings: saved => {
                    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                    saved.oai_settings.openai_max_tokens = 300;
                    saved.oai_settings.openai_max_context = 256000;
                },
            });
            const page = await account.open({ workspace: false, timeout: 30000 });
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            await openMode(page);

            await startCrownOfThistles(page, { phone });

            // Opening prose comes from the mock model, never template words, with zero leaked thinking.
            const story = page.locator(`${ROOT} .bk-story`);
            await expect(story).toContainText(OPENING_LINE, { timeout: 15000 });
            const openingText = await story.textContent();
            expect(openingText).not.toContain(THINKING_MARKER);
            expect(openingText).not.toContain('<think>');
            await expect(page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`)).toHaveCount(0);

            // Take a story turn and verify live model narration and clean rendering.
            const beforeTurn = await currentTurnNumber(page);
            await chooseBest(page, phone);
            await expect.poll(async () => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(beforeTurn);
            await waitForChoices(page);
            await settleCssTransitions(page);

            await expect(story).toContainText(TURN_LINE, { timeout: 15000 });
            const turnText = await story.textContent();
            expect(turnText).not.toContain(THINKING_MARKER);
            expect(turnText).not.toContain('<think>');
            await expect(page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`)).toHaveCount(0);

            // Every Storyteller model request must respect the 16,384+ output token floor despite the 300-token chat limit.
            expect(seenRequests.length).toBeGreaterThanOrEqual(2);
            for (const req of seenRequests) {
                expect(req.max_tokens).toBeGreaterThanOrEqual(16384);
            }

            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `storyteller-live-crown-${device}`);
        } finally {
            app.provider.mode.reply = null;
        }
    });
}

test('opening pending state, failure notice and one-tap retry recover into live opening prose', async ({ app }) => {
    test.setTimeout(180000);
    const providerOrigin = app.provider.url.replace(/\/v1$/, '');
    const seenRequests = [];
    const originalReply = app.provider.mode.reply;
    app.provider.mode.reply = createReasoningMockReply(seenRequests);
    app.provider.mode.httpError = { status: 503, body: { error: { message: 'Temporary outage' } } };

    try {
        enableBkLiveChoices(app.provider);
        const account = await app.account({
            phone: false,
            seedConversation: false,
            activeConnection: true,
            configureSettings: saved => {
                saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                saved.oai_settings.openai_max_tokens = 300;
                saved.oai_settings.openai_max_context = 256000;
            },
        });
        const page = await account.open({ workspace: false, timeout: 30000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openMode(page);

        await press(page, page.locator(`${ROOT} .bk-new-game`), false);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        const crownPick = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-scenario-id='crown-of-thistles'] .bk-scn-pick`);
        await crownPick.scrollIntoViewIfNeeded();
        await press(page, crownPick, false);
        await goToSetupStep(page, 'character', false);
        await page.locator('#bk-setup-name').fill('Pippa Briar');
        await goToSetupStep(page, 'rules', false);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), false);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), false);
        await goToSetupStep(page, 'terms', false);
        await press(page, page.locator('#bk-setup-accept'), false);
        // Hold only the opening call, once the powers panel is idle.
        await expect(page.locator(`${ROOT} .bk-powers .bk-working`)).toHaveAttribute('data-bk-working', 'idle', { timeout: 30000 });
        app.provider.mode.hold = ['mewmory-writer', MODEL];
        await press(page, page.locator(`${ROOT} .bk-begin`), false);

        // While the opening model call is in flight, the table shows the live working card rather than template text.
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        const pendingNote = page.locator(`${ROOT} .bk-story [data-bk-opening-pending='true']`);
        await expect(pendingNote).toBeVisible({ timeout: 15000 });
        await expect(pendingNote.locator('.bk-working-label')).toContainText(/opening scene|setting the scene/i);
        await expect(page.locator(`${ROOT} .bk-story .bk-opening`)).toHaveCount(0);

        // Release the held failing request -> honest fallback banner + Retry opening button appear via SSE.
        await fetch(`${providerOrigin}/fixture/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const notice = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`);
        await expect(notice).toBeVisible({ timeout: 15000 });
        await expect(notice).toHaveAttribute('data-bk-notice', 'model_error');
        const retryBtn = notice.locator('.bk-storyteller-retry');
        await expect(retryBtn).toBeVisible();
        await waitForChoices(page);

        // Recover provider and retry with one click -> live opening prose replaces the template and clears the notice.
        app.provider.mode.httpError = null;
        await press(page, retryBtn, false);
        await expect(page.locator(`${ROOT} .bk-story`)).toContainText(OPENING_LINE, { timeout: 20000 });
        await expect(page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`)).toHaveCount(0);
        expect(await layoutProblems(page)).toEqual([]);
    } finally {
        app.provider.mode.hold = '';
        app.provider.mode.httpError = null;
        await fetch(`${providerOrigin}/fixture/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
        app.provider.mode.reply = originalReply;
    }
});

for (const device of ['phone', 'desktop']) {
    test(`the Character step drafts no powers on its own with a connected Storyteller on ${device}`, async ({ app }) => {
        test.setTimeout(120000);
        const phone = device === 'phone';
        enableBkLiveChoices(app.provider);
        const account = await app.account({
            phone,
            seedConversation: false,
            activeConnection: true,
            configureSettings: saved => {
                saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
            },
        });
        const page = await account.open({ workspace: false, timeout: 30000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        const compiles = [];
        page.on('request', request => {
            if (request.method() === 'POST' && /\/powers\/compile$/.test(new URL(request.url()).pathname)) compiles.push(request.url());
        });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        const crownPick = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-scenario-id='crown-of-thistles'] .bk-scn-pick`);
        await crownPick.scrollIntoViewIfNeeded();
        await press(page, crownPick, phone);
        await goToSetupStep(page, 'character', phone);
        const powers = page.locator(`${ROOT} .bk-powers`);
        await powers.scrollIntoViewIfNeeded();
        await expect(powers).toBeInViewport();
        await page.waitForTimeout(3000);
        expect(compiles).toEqual([]);
        await expect(page.locator('#bk-powers-text')).toBeEnabled();
        await expect(page.locator(`${ROOT} .bk-powers .bk-working`)).toHaveAttribute('data-bk-working', 'idle');
        await expect(page.locator(`${ROOT} .bk-powers-fit`)).toBeEnabled();
    });
}
