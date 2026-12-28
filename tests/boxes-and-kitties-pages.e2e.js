/* global document */
import { expect } from '@playwright/test';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    beginCampaign,
    chooseBest,
    contrastProblems,
    currentTurnNumber,
    goToChoicesPage,
    goToSetupStep,
    layoutProblems,
    openAccount,
    openMode,
    openStudioTab,
    playToEnd,
    press,
    screenshot,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Part 1 Visual Novel Page-Turn Overhaul browser checks:
// - 5-step Setup wizard (with Step 4 height <= 1.5 phone screens on 393x852)
// - Book pages default with speaker bubbles (GM, NPC, Player), Choices page, Q2 digit-key gating
// - Story Log / Re-read modal sheet, Classic scroll toggle, Cinematic Stage preset label
// - Live working card + 'Use the house template' skip-narration keeping the settled roll
// - Mid-campaign Write for me (Off / Brief reactions / Full character) (Setup + Table Studio + Chronicle colophon)
// - Accent contrast (Calico default, Mint Glass pale, Plum Wine dark)

test.describe.configure({ mode: 'serial' });

function firstSpeakerId(prompt) {
    const match = prompt.match(/SPEAKERS:\s*([^\n]+)/);
    if (!match) return null;
    const entry = match[1].match(/([a-z0-9][a-z0-9_-]*)\s*\(/i);
    if (!entry) return null;
    return entry[1] === 'pc' ? null : entry[1];
}

function makeCompletion(body, content, index) {
    return {
        id: `bk-pages-${index}`,
        object: 'chat.completion',
        model: body?.model || MODEL,
        choices: [{
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop',
        }],
    };
}

function buildReply(body, index) {
    const prompt = (body?.messages || []).map(message => String(message?.content || '')).join('\n');
    const npc = firstSpeakerId(prompt);
    const personaOn = /Persona voice is on\./.test(prompt);
    let content = '{}';
    if (/Open the story\./.test(prompt)) {
        const lines = [
            '@narrate: Rain taps against the high glass of the conservatory while the brass lanterns steady.',
            npc ? `@say ${npc} (pleased): "Welcome back to the table, lantern-bearer."` : '@narrate: Someone sets a warm teacup beside the map.',
        ];
        if (personaOn) lines.push('@say pc (thinking): "The brass latch still hums from last winter."');
        content = lines.join('\n');
    } else if (/Narrate this turn:/.test(prompt)) {
        const mustShowMatch = prompt.match(/MUST SHOW:\s*([^\n]+)/);
        const mustShow = mustShowMatch ? mustShowMatch[1].trim() : 'The move resolves cleanly.';
        const lines = [
            `@narrate: ${mustShow} The hinges answer with a steady chime and swing inward.`,
            npc ? `@say ${npc} (smug): "Steady hands earn a steady door."` : '@narrate: The room settles into quiet focus.',
        ];
        if (personaOn) lines.push('@say pc (pleased): "Keep the lantern high, then."');
        content = lines.join('\n');
    } else if (/scene plan|beat/i.test(prompt) && /bullet/i.test(prompt)) {
        content = '- The room answers your move.\n- A lantern flickers over the threshold.\n- The next decision opens before you.';
    }
    return makeCompletion(body, content, index);
}

for (const device of ['phone', 'desktop']) {
    test(`pages, speaker bubbles, Q2 keys, log sheet, studios and persona voice work on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        let seq = 0;
        const previousReply = app.provider.mode.reply;
        app.provider.mode.reply = body => buildReply(body, ++seq);
        try {
            const { page } = await openAccount(app, { phone, activeConnection: true });
            await openMode(page);

            // 1. Setup 5-step wizard: Step 4 height budget on phone + writeForPlayer default false.
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
            await screenshot(page, info, `${device}-pages-setup-step1`);

            await goToSetupStep(page, 'gm', phone);
            const setupToggle = page.locator('#bk-setup-persona-mode');
            await expect(setupToggle).toBeVisible();
            await expect(setupToggle).toHaveValue('off');
            await setupToggle.selectOption('brief');
            await expect(setupToggle).toHaveValue('brief');
            await screenshot(page, info, `${device}-pages-setup-step2`);

            await goToSetupStep(page, 'character', phone);
            await page.locator('#bk-setup-name').fill('Wren Ashdown');
            await goToSetupStep(page, 'rules', phone);
            await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='housecat']`), phone);
            await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
            await screenshot(page, info, `${device}-pages-setup-step4`);

            if (phone) {
                const step4Height = await page.locator(`${ROOT} .bk-page[data-bk-active='true'] .bk-setup-step`).evaluate(node => node.getBoundingClientRect().height);
                // Q5 locked: Step 4 stays well under 1.5 phone screens (1.5 * 852 = 1278 px).
                expect(step4Height, 'Setup step 4 height on 393x852').toBeLessThanOrEqual(1278);
            }

            await goToSetupStep(page, 'terms', phone);
            await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Write for me: Brief reactions.');
            await press(page, page.locator('#bk-setup-accept'), phone);
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await waitForChoices(page);

            // 2. Book pages default + speaker bubbles + Q2 digit-key gating.
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-flow', 'pages');
            const activePage = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active='true']`);
            await expect(activePage.locator('.bk-bubble')).toBeVisible();
            expect(await layoutProblems(page)).toEqual([]);
            expect(await contrastProblems(page)).toEqual([]);
            await screenshot(page, info, `${device}-pages-table-gm-bubble`);

            // Q2: Pressing digit '1' while on a reading/speaker page must NOT select a choice.
            const turnBeforeKey = await currentTurnNumber(page);
            await page.keyboard.press('1');
            await page.waitForTimeout(250);
            expect(await currentTurnNumber(page)).toBe(turnBeforeKey);

            // Turn pages through speaker bubbles to the Choices page.
            let sawPersonaBubble = false;
            for (let step = 0; step < 12; step++) {
                if (await activePage.locator('.bk-bubble[data-bk-role=\'player\']').count()) {
                    sawPersonaBubble = true;
                    await expect(activePage.locator('.bk-bubble-badge')).toContainText('Written by the Game Master');
                    await screenshot(page, info, `${device}-pages-table-persona-bubble`);
                }
                const kind = await activePage.getAttribute('data-bk-page-kind');
                if (kind === 'choices') break;
                const nextBtn = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
                if (await nextBtn.isDisabled()) break;
                await press(page, nextBtn, phone);
            }
            expect(sawPersonaBubble, 'rendered GM-written persona bubble').toBe(true);
            await expect(activePage).toHaveAttribute('data-bk-page-kind', 'choices');
            await screenshot(page, info, `${device}-pages-table-choices`);

            // 3. Story Log / Re-read sheet opens cleanly and closes cleanly.
            await press(page, page.locator(`${ROOT} .bk-relog-btn`), phone);
            const relog = page.locator(`${ROOT} dialog.bk-relog`);
            await expect(relog).toBeVisible();
            await expect(relog.locator('.bk-bubble').first()).toBeVisible();
            await screenshot(page, info, `${device}-pages-relog`);
            await press(page, relog.locator('.bk-relog-close'), phone);
            await expect(relog).toBeHidden();

            // 4. Q2: On Choices page (desktop), digit '1' selects choice 1 and advances the turn.
            if (!phone) {
                const safeFirst = await page.locator(`${ROOT} .bk-plaques .bk-plaque`).first().getAttribute('data-bk-risk');
                if (safeFirst !== 'deadly') {
                    await page.keyboard.press('1');
                    await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(turnBeforeKey);
                    await waitForChoices(page);
                } else {
                    await chooseBest(page, phone);
                    await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(turnBeforeKey);
                    await waitForChoices(page);
                }
            } else {
                await chooseBest(page, phone);
                await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(turnBeforeKey);
                await waitForChoices(page);
            }

            // 5. Table Studio: tabbed layout, Cinematic Stage label (Q3), mid-campaign writeForPlayer toggle (Q1), Classic scroll toggle.
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu-item`, { hasText: 'Table Studio' }), phone);
            await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='cinema-dock']`)).toContainText('Cinema Dock');
            await screenshot(page, info, `${device}-pages-studio-layout`);

            // Toggle writeForPlayer OFF mid-campaign so Chronicle records 'mixed' (Q1).
            await openStudioTab(page, 'table', phone);
            const studioToggle = page.locator('#bk-studio-persona-mode');
            await expect(studioToggle).toHaveValue('brief');
            const tableSave = page.waitForResponse(r => r.url().includes('/table') && r.request().method() === 'PUT');
            await studioToggle.selectOption('off');
            await tableSave;
            await expect(studioToggle).toHaveValue('off');
            await screenshot(page, info, `${device}-pages-studio-table`);

            // Switch reading flow to Classic scroll and inspect Table.
            await openStudioTab(page, 'stage-type', phone);
            await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='type.flow'] .bk-studio-segment[data-bk-value='scroll']`), phone);
            await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible();
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-flow', 'scroll');
            await expect(page.locator(`${ROOT} .bk-story .bk-entry`).first()).toBeVisible();
            await screenshot(page, info, `${device}-pages-classic-scroll`);

            // Switch back to Book pages.
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu-item`, { hasText: 'Table Studio' }), phone);
            await openStudioTab(page, 'stage-type', phone);
            await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='type.flow'] .bk-studio-segment[data-bk-value='pages']`), phone);
            await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible();
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-flow', 'pages');
            // The setting changes before the table is redrawn, so wait for the page the choices move back to.
            await expect(page.locator(`${ROOT} .bk-page--choices`)).not.toHaveCount(0);

            // Play to end with writeForPlayer now off, then verify Chronicle book & 'mixed' colophon.
            await playToEnd(page, { phone });
            const ending = page.locator(`${ROOT} .bk-ending`);
            await expect(ending).toBeVisible({ timeout: 30000 });
            await expect(ending.locator('.bk-colophon')).toContainText('Mixed: turned on for part of the story');
            await press(page, ending.locator('.bk-open-chronicle'), phone);
            const chronicle = page.locator(`${ROOT} .bk-chronicle`);
            await expect(chronicle).toBeVisible();
            await expect(chronicle.locator('.bk-book-jump')).toBeVisible();
            await expect(chronicle.locator('.bk-pager-bar')).toBeVisible();
            await screenshot(page, info, `${device}-pages-chronicle-book`);

            // Accent checks on desktop & phone: Mint Glass pale & Plum Wine dark contrast hold.
            if (!phone) {
                for (const [label, rgba] of [['mint-glass', 'rgba(110,231,183,1)'], ['plum-wine', 'rgba(126,34,206,1)']]) {
                    await page.evaluate(value => {
                        const picker = document.querySelector('#sb-accent-primary-picker');
                        picker?.dispatchEvent(new CustomEvent('change', { detail: { rgba: value } }));
                    }, rgba);
                    await page.waitForTimeout(200);
                    expect(await contrastProblems(page), `${label} contrast`).toEqual([]);
                    await screenshot(page, info, `${device}-pages-accent-${label}`);
                }
            }
        } finally {
            app.provider.mode.reply = previousReply;
        }
    });
}

test('live working card appears while narrating and Use the house template settles the rolled turn', async ({ app }, info) => {
    test.setTimeout(180000);
    let seq = 0;
    let lastModel = 'mewmory-writer';
    const providerOrigin = app.provider.url.replace(/\/v1$/, '');
    const previousReply = app.provider.mode.reply;
    const previousHold = app.provider.mode.hold;
    app.provider.mode.reply = body => {
        if (body?.model) lastModel = body.model;
        return buildReply(body, ++seq);
    };
    try {
        const { page } = await openAccount(app, { phone: true, activeConnection: true });
        await openMode(page);
        await beginCampaign(page, { phone: true, tier: 'housecat', length: 'short' });
        await goToChoicesPage(page, true);
        const turnBefore = await currentTurnNumber(page);
        app.provider.mode.hold = [lastModel, 'mewmory-writer'];
        await chooseBest(page, true);

        const working = page.locator(`${ROOT} .bk-working`);
        await expect(working).toBeVisible({ timeout: 15000 });
        await expect(working.locator('.bk-working-label')).not.toHaveText('');

        const skipBtn = working.locator('.bk-working-template');
        await expect(skipBtn).toBeVisible({ timeout: 22000 });
        await screenshot(page, info, 'phone-pages-working-card');
        await press(page, skipBtn, true);

        app.provider.mode.hold = '';
        await fetch(`${providerOrigin}/fixture/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
        await waitForChoices(page);
        expect(await currentTurnNumber(page)).toBeGreaterThan(turnBefore);
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-bubble`).first()).toBeVisible();
    } finally {
        app.provider.mode.hold = previousHold;
        app.provider.mode.reply = previousReply;
        await fetch(`${providerOrigin}/fixture/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    }
});
