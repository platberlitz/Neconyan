/* global document, window */
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, chooseBest, currentTurnNumber, goToSetupStep, layoutProblems, openMode, openWebKitAccount, press, screenshot, tableState, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { enableBkLiveChoices } from './boxes-and-kitties-live-choices-e2e-adapter.js';

// Story requests run as server jobs: the first opening keeps a manual art upload that lands while
// it is written, a reload or a backgrounded phone tab reattaches to the same job instead of sending
// it again, and Stop leaves the roll paused with Retry. Real WebKit results are inferred for iOS.

test.describe.configure({ mode: 'serial' });

const OPENING_LINE = 'Thistle crowns rattle along the moonlit hedge-wall while the steward waits for your word.';
const TURN_LINE = 'The garden lanterns dip toward the flagstones as the court weighs the consequence of your move.';

function storyReply(seen) {
    return body => {
        const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
        let content = '{}';
        if (/Open the story\./.test(prompt)) {
            seen.opening += 1;
            // The opening brings in the scenario's main character, or it earns a rewrite request.
            content = `${OPENING_LINE} Sir Hesketh Marr lowers his lantern as Pippa Briar hears the gate click shut behind her.`;
        } else if (/Narrate this turn:/.test(prompt)) {
            seen.turn += 1;
            content = `${TURN_LINE} A whisper passes down the stone gallery.`;
        } else if (/scene plan|beat/i.test(prompt) && /bullet/i.test(prompt)) {
            content = '- The steward lifts his lantern.\n- Your decision lands across the court.\n- The next move opens.';
        }
        seen.lastRoles.push(body.messages?.at(-1)?.role);
        return {
            id: `bk-durable-${seen.opening}-${seen.turn}`,
            object: 'chat.completion',
            model: body.model || 'mewmory-writer',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        };
    };
}

// A short quiet window in which no second story request may be sent.
const quiet = () => new Promise(resolve => setTimeout(resolve, 1500));

const SETTINGS = saved => {
    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
    saved.oai_settings.openai_max_tokens = 300;
    saved.oai_settings.openai_max_context = 256000;
};

async function openLive(app, { phone, engine }) {
    if (engine === 'webkit') {
        const opened = await openWebKitAccount(app, { phone, activeConnection: true, configureSettings: SETTINGS });
        return { page: opened.page, close: () => opened.browser.close() };
    }
    enableBkLiveChoices(app.provider);
    const account = await app.account({ phone, seedConversation: false, activeConnection: true, configureSettings: SETTINGS });
    const page = await account.open({ workspace: false, timeout: 30000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await openMode(page);
    return { page, close: async () => {} };
}

function liveTicket(page, kind) {
    return page.evaluate(async wanted => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        const { generations } = await createApi().call('GET', '/generations?live=1');
        return generations.find(ticket => ticket.kind === wanted) || null;
    }, kind);
}

async function ticketFromServer(page, appUrl, id) {
    const response = await page.context().request.get(`${appUrl}/api/boxes-and-kitties/generations/${id}`);
    return (await response.json()).generation;
}

async function setHidden(page, hidden) {
    await page.evaluate(value => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
        document.dispatchEvent(new Event('visibilitychange'));
        if (!value) window.dispatchEvent(new Event('pageshow'));
    }, hidden);
}

async function reopenCampaign(page, id, phone) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await openMode(page);
    const table = page.locator(`${ROOT} .bk-table-view`);
    if (!await table.isVisible().catch(() => false)) {
        const card = page.locator(`${ROOT} [data-campaign-id='${id}']`).first();
        await expect(card).toBeVisible({ timeout: 15000 });
        await press(page, card, phone);
    }
    await expect(table).toBeVisible({ timeout: 30000 });
}

async function startCampaign(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    const crownPick = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-scenario-id='crown-of-thistles'] .bk-scn-pick`);
    await crownPick.scrollIntoViewIfNeeded();
    await press(page, crownPick, phone);
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Pippa Briar');
    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    // Hold the model only once the powers panel is idle.
    await expect(page.locator(`${ROOT} .bk-powers .bk-working`)).toHaveAttribute('data-bk-working', 'idle', { timeout: 30000 });
}

async function uploadSceneArt(page, id) {
    return page.evaluate(async campaignId => {
        const canvas = document.createElement('canvas');
        canvas.width = 96;
        canvas.height = 64;
        const paint = canvas.getContext('2d');
        paint.fillStyle = 'rgb(90, 120, 80)';
        paint.fillRect(0, 0, 96, 64);
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        const result = await createApi().uploadCampaignAsset(campaignId, {
            kind: 'background', slot: 'scene', data: canvas.toDataURL('image/png'), mime: 'image/png', label: 'Hedge court',
        });
        return result.slots?.scene?.assetId || null;
    }, id);
}

const VARIANTS = [
    { engine: 'chromium', phone: true, label: 'chromium-phone' },
    { engine: 'chromium', phone: false, label: 'chromium-desktop' },
    { engine: 'webkit', phone: true, label: 'webkit-phone' },
];

for (const { engine, phone, label } of VARIANTS) {
    test(`a stopped opening offers Retry until the model tells it (${label})`, async ({ app }, info) => {
        test.setTimeout(240000);
        const providerOrigin = app.provider.url.replace(/\/v1$/, '');
        const release = () => fetch(`${providerOrigin}/fixture/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const originalReply = app.provider.mode.reply;
        app.provider.mode.reply = storyReply({ opening: 0, turn: 0, lastRoles: [] });
        const { page, close } = await openLive(app, { phone, engine });
        try {
            await startCampaign(page, phone);
            app.provider.mode.hold = ['mewmory-writer', MODEL];
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect.poll(() => liveTicket(page, 'begin').then(ticket => ticket?.campaignId || null), { timeout: 15000 }).not.toBeNull();
            const opening = await liveTicket(page, 'begin');
            const stopped = await page.evaluate(async id => {
                const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
                return (await createApi().call('POST', `/generations/${id}/stop`, {})).generation;
            }, opening.operationId);
            expect(stopped).toMatchObject({ status: 'cancelled', reason: 'stopped', retryable: true });
            const notice = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`);
            await expect(notice).toContainText('The opening', { timeout: 30000 });
            const retry = notice.getByRole('button', { name: 'Retry' });
            // The notice stands under the page buttons on desktop, where the table scrolls.
            if (!phone) await retry.scrollIntoViewIfNeeded();
            await expect(retry).toBeInViewport({ ratio: 1 });
            await expect(notice.getByRole('button', { name: 'Dismiss' })).toHaveCount(0);
            await screenshot(page, info, `${label}-opening-retry`);
            app.provider.mode.hold = '';
            await release();
            await press(page, retry, phone);
            await expect(page.locator(`${ROOT} .bk-story`)).toContainText(OPENING_LINE, { timeout: 30000 });
            await waitForChoices(page);
            await expect(notice).toHaveCount(0);
        } finally {
            app.provider.mode.hold = '';
            app.provider.mode.reply = originalReply;
            await release().catch(() => {});
            await close();
        }
    });

    test(`story requests survive reloads, backgrounding and Stop (${label})`, async ({ app }, info) => {
        test.setTimeout(300000);
        const providerOrigin = app.provider.url.replace(/\/v1$/, '');
        const release = () => fetch(`${providerOrigin}/fixture/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const seen = { opening: 0, turn: 0, lastRoles: [] };
        const originalReply = app.provider.mode.reply;
        app.provider.mode.reply = storyReply(seen);
        const opened = await openLive(app, { phone, engine });
        const { page } = opened;
        const posts = { begin: 0, choose: 0 };
        page.on('request', request => {
            if (request.method() !== 'POST') return;
            if (/\/api\/boxes-and-kitties\/begin$/.test(request.url())) posts.begin += 1;
            if (/\/campaigns\/[^/]+\/choose$/.test(request.url())) posts.choose += 1;
        });

        try {
            // 1. First opening: hold the storyteller, upload art while it writes, then reload mid-write.
            await startCampaign(page, phone);
            app.provider.mode.hold = ['mewmory-writer', MODEL];
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            const pending = page.locator(`${ROOT} .bk-story [data-bk-opening-pending='true']`);
            await expect(pending).toBeVisible({ timeout: 15000 });
            await expect.poll(() => liveTicket(page, 'begin').then(ticket => ticket?.campaignId || null), { timeout: 15000 }).not.toBeNull();
            const opening = await liveTicket(page, 'begin');
            const sceneAsset = await uploadSceneArt(page, opening.campaignId);
            expect(sceneAsset).toBeTruthy();

            await reopenCampaign(page, opening.campaignId, phone);
            await expect(pending).toBeVisible({ timeout: 15000 });
            await settleCssTransitions(page);
            await screenshot(page, info, `${label}-opening-reattached`);

            // The connection drops while the storyteller answers; coming back online reads the result.
            await page.context().setOffline(true);
            await release();
            await expect.poll(() => ticketFromServer(page, app.url, opening.operationId).then(ticket => ticket.status), { timeout: 20000 }).toBe('completed');
            await page.context().setOffline(false);
            await page.evaluate(() => window.dispatchEvent(new Event('online')));
            await expect(page.locator(`${ROOT} .bk-story`)).toContainText(OPENING_LINE, { timeout: 20000 });
            await expect(page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`)).toHaveCount(0);
            await waitForChoices(page);
            const openingState = await page.evaluate(async id => {
                const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
                const view = await createApi().campaign(id);
                return { source: view.state.opening?.source, scene: view.assets?.slots?.scene?.assetId || null };
            }, opening.campaignId);
            expect(openingState).toEqual({ source: 'model', scene: sceneAsset });
            expect(seen.opening).toBe(1);
            expect(posts.begin).toBe(1);
            expect(await layoutProblems(page)).toEqual([]);
            await settleCssTransitions(page);
            await screenshot(page, info, `${label}-opening-clean`);

            // 2. Mid-turn: the tab goes to the background and offline while the turn is written.
            const turnBefore = await currentTurnNumber(page);
            app.provider.mode.hold = ['mewmory-writer', MODEL];
            await chooseBest(page, phone);
            await expect.poll(() => liveTicket(page, 'turn').then(ticket => ticket?.status || null), { timeout: 15000 }).toBe('running');
            const turn = await liveTicket(page, 'turn');
            await setHidden(page, true);
            await page.context().setOffline(true);
            await release();
            await expect.poll(() => ticketFromServer(page, app.url, turn.operationId).then(ticket => ticket.status), { timeout: 30000 }).toBe('completed');
            const turnCalls = seen.turn;
            await page.context().setOffline(false);
            await setHidden(page, false);
            await expect.poll(async () => (await waitForChoices(page)).phase, { timeout: 30000 }).toBe('awaiting-choice');
            await expect(page.locator(`${ROOT} .bk-story`)).toContainText(TURN_LINE, { timeout: 20000 });
            expect(await currentTurnNumber(page)).toBeGreaterThan(turnBefore);
            await quiet();
            expect(seen.turn).toBe(turnCalls);
            expect(posts.choose).toBe(1);

            // 3. Stop: the roll stays paused with Retry, and the late reply never lands.
            // The story view is paged, so count model-told turns on the server.
            const toldTurns = () => page.evaluate(async ({ id, line }) => {
                const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
                const view = await createApi().campaign(id);
                return (view.state.turns || []).filter(turn => (turn.narration || '').includes(line)).length;
            }, { id: opening.campaignId, line: TURN_LINE });
            const turnLinesBefore = await toldTurns();
            app.provider.mode.hold = ['mewmory-writer', MODEL];
            await chooseBest(page, phone);
            await expect.poll(() => liveTicket(page, 'turn').then(ticket => ticket?.status || null), { timeout: 15000 }).toBe('running');
            const stopped = await page.evaluate(async () => {
                const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
                const api = createApi();
                const { generations } = await api.call('GET', '/generations?live=1');
                const ticket = generations.find(entry => entry.kind === 'turn');
                return (await api.call('POST', `/generations/${ticket.operationId}/stop`, {})).generation;
            });
            expect(stopped).toMatchObject({ status: 'cancelled', reason: 'stopped', retryable: true });
            await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-phase', 'paused-error', { timeout: 15000 });
            const story = page.locator(`${ROOT} .bk-story`);
            await expect(story.locator('.bk-page[data-bk-active="true"] .bk-entry:not(.is-pending)')).toBeVisible();
            await expect(story).toContainText(TURN_LINE);
            await expect(story.locator('.bk-entry.is-pending')).toHaveCount(1);
            await settleCssTransitions(page);
            await screenshot(page, info, `${label}-turn-stopped`);
            await press(page, story.locator('.bk-to-choices-btn'), phone);
            await expect(story.locator('.bk-page[data-bk-active="true"] .bk-resume')).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-choices`)).toContainText('You stopped the storyteller');
            await release();
            await quiet();
            await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-phase', 'paused-error');
            expect(await toldTurns()).toBe(turnLinesBefore);
            expect(await layoutProblems(page)).toEqual([]);
            // The notice also offers Retry directly from the reading pages.
            const noticeRetry = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-retry`);
            await expect(noticeRetry).toBeVisible();
            await press(page, noticeRetry, phone);
            await expect.poll(async () => (await tableState(page)).phase, { timeout: 30000 }).toBe('awaiting-choice');
            await expect.poll(toldTurns, { timeout: 20000 }).toBe(turnLinesBefore + 1);
            expect(seen.lastRoles).not.toContain('assistant');
        } finally {
            app.provider.mode.hold = '';
            await release().catch(() => {});
            app.provider.mode.reply = originalReply;
            await page.context().setOffline(false).catch(() => {});
            await opened.close();
        }
    });
}
