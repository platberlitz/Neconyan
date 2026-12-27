/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect, webkit } from '@playwright/test';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import {
    ROOT,
    chooseBest,
    contrastProblems,
    goToSetupStep,
    layoutProblems,
    openAccount,
    openMode,
    openStudioTab,
    press,
    settle,
    useAccent,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Real-app E2E for Boxes & Kitties Story & Prose Controls:
// - NSFW Mode & Gooner Mode independence, OFF defaults on new campaigns, choice steering
// - 5 mutually exclusive Scene focuses + 3 independent switches
// - 9 editable tones (max 2 active, Main/Second ordering, 3rd-tap announcement)
// - Campaign-only tone instruction edit vs explicit "Save as my default" per tone
// - Mid-turn toggle does not abort an in-flight turn; applies cleanly to next turn
// - Clean game labels (zero external preset names)
// - Phone (393x852), Desktop (1280x900), and real Linux WebKit (393x852, iOS inferred)

test.describe.configure({ mode: 'serial' });

const MINT = 'rgba(110, 231, 183, 1)';
const PLUM = 'rgba(126, 34, 206, 1)';
const SCREENS_DIR = process.env.BK_STORY_CONTROLS_SCREENS_DIR || '';

async function saveShot(page, name) {
    if (!SCREENS_DIR) return;
    fs.mkdirSync(SCREENS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENS_DIR, `${name}.png`), fullPage: false });
}

function makeCompletion(body, content, index) {
    return {
        id: `bk-story-${index}`,
        object: 'chat.completion',
        model: body?.model || MODEL,
        choices: [{
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop',
        }],
    };
}

function buildStoryReply(body, index, seenPrompts) {
    const prompt = (body?.messages || []).map(message => String(message?.content || '')).join('\n');
    seenPrompts.push(prompt);
    if (/Open the story\./.test(prompt)) {
        return makeCompletion(body, [
            '@narrate: Rain taps against the skylight while a brass kettle hums on the counter.',
            '@aside: Somebody left a folded brass key beside the brass register.',
        ].join('\n'), index);
    }
    if (/Narrate this turn:/.test(prompt)) {
        const mustShowMatch = prompt.match(/MUST SHOW:\s*([^\n]+)/);
        const mustShow = mustShowMatch ? mustShowMatch[1].trim() : 'The move resolves cleanly.';
        return makeCompletion(body, [
            `@narrate: ${mustShow} Steam curls past the brass counter as the corridor opens ahead.`,
            '@aside: The lantern wick steadies in the draught.',
        ].join('\n'), index);
    }
    if (/choices/i.test(prompt)) {
        return makeCompletion(body, JSON.stringify({
            choices: [
                { id: 'c1', label: 'Inspect the brass key', verb: 'investigate', risk: 'safe', target: 'key' },
                { id: 'c2', label: 'Step into the damp alley', verb: 'explore', risk: 'risky', target: 'alley' },
                { id: 'c3', label: 'Call across the counter', verb: 'talk', risk: 'safe', target: 'counter' },
            ],
        }), index);
    }
    return makeCompletion(body, '{}', index);
}

async function fetchBkSettings(page) {
    return page.evaluate(async () => {
        const response = await fetch('/api/boxes-and-kitties/settings', { credentials: 'same-origin' });
        return response.json();
    });
}

async function openStoryControlsInStudio(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible();
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 15000 });
    await openStudioTab(page, 'notes', phone);
    const storySection = page.locator(`${ROOT} [data-bk-group="story"] .bk-story-controls`);
    await expect(storySection).toBeVisible({ timeout: 10000 });
    await settle(page);
    return storySection;
}

async function closeStudio(page, phone) {
    const backBtn = page.locator(`${ROOT} .bk-studio-back`).first();
    if (await backBtn.isVisible()) {
        await press(page, backBtn, phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 15000 });
        await settle(page);
    }
}

async function touchTargetProblems(page, containerSelector) {
    return page.evaluate(selector => {
        const root = document.querySelector(selector);
        if (!root) return ['missing container'];
        const bad = [];
        const controls = root.querySelectorAll('button, select, input[type="checkbox"], summary');
        for (const el of controls) {
            if (el.getClientRects().length === 0) continue;
            const rect = el.getBoundingClientRect();
            const target = el.tagName === 'INPUT' && el.closest('label') ? el.closest('label').getBoundingClientRect() : rect;
            if (target.height < 43.5) {
                bad.push(`${el.tagName}.${el.className || 'plain'} height=${Math.round(target.height)}px`);
            }
        }
        return bad;
    }, containerSelector);
}

for (const device of ['phone', 'desktop']) {
    test(`story & prose controls end-to-end flow on ${device}`, async ({ app }) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        let seq = 0;
        const seenPrompts = [];
        let delayNextTurnMs = 0;
        const previousReply = app.provider.mode.reply;
        app.provider.mode.reply = async body => {
            const prompt = (body?.messages || []).map(message => String(message?.content || '')).join('\n');
            if (delayNextTurnMs > 0 && /Narrate this turn:/.test(prompt)) {
                const waitMs = delayNextTurnMs;
                delayNextTurnMs = 0;
                await new Promise(resolve => setTimeout(resolve, waitMs));
            }
            return buildStoryReply(body, ++seq, seenPrompts);
        };

        try {
            const { page } = await openAccount(app, { phone, activeConnection: true });
            await openMode(page);

            // 1. Setup Step 4: verify clean labels and OFF defaults before starting campaign.
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
            await goToSetupStep(page, 'character', phone);
            await page.locator('#bk-setup-name').fill(phone ? 'Mina Vale' : 'Rowan Pike');
            await goToSetupStep(page, 'rules', phone);

            const storyDrawer = page.locator(`${ROOT} [data-bk-setup-extra="story"]`);
            await press(page, storyDrawer.locator('> summary'), phone);
            const setupStory = storyDrawer.locator('.bk-story-controls');
            await expect(setupStory).toBeVisible();

            // NSFW Mode and Gooner Mode start OFF; Focus is As written; 3 switches OFF; 9 tones visible.
            const setupNsfw = setupStory.locator('[data-bk-story-toggle="nsfwMode"]');
            const setupGooner = setupStory.locator('[data-bk-story-toggle="goonerMode"]');
            await expect(setupNsfw).toHaveAttribute('aria-checked', 'false');
            await expect(setupGooner).toHaveAttribute('aria-checked', 'false');
            await expect(setupStory.locator('[data-bk-story-focus]')).toHaveValue('none');
            await expect(setupStory.locator('[data-bk-story-switch]')).toHaveCount(3);
            await expect(setupStory.locator('[data-bk-story-tone]')).toHaveCount(9);

            // Clean labels in Prose drawer too (zero external preset names).
            const proseDrawer = page.locator(`${ROOT} [data-bk-setup-extra="prose"]`);
            await press(page, proseDrawer.locator('> summary'), phone);
            await expect(proseDrawer).toContainText('Standard prose');
            await press(page, proseDrawer.locator('details > summary').first(), phone);
            await expect(proseDrawer).toContainText('Ban 55 common names');
            const setupText = await page.locator(`${ROOT} .bk-setup`).innerText();
            expect(setupText).not.toMatch(/pura|ethereality/i);

            // Start campaign with default OFF modes.
            await goToSetupStep(page, 'terms', phone);
            await press(page, page.locator('#bk-setup-accept'), phone);
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await waitForChoices(page);
            await settle(page);

            // 2. Open Table Studio -> Notes -> Story & prose mid-campaign.
            const studioStory = await openStoryControlsInStudio(page, phone);
            const nsfwToggle = studioStory.locator('[data-bk-story-toggle="nsfwMode"]');
            const goonerToggle = studioStory.locator('[data-bk-story-toggle="goonerMode"]');

            // Independent NSFW Mode & Gooner Mode toggles.
            await expect(nsfwToggle).toHaveAttribute('aria-checked', 'false');
            await expect(goonerToggle).toHaveAttribute('aria-checked', 'false');
            // The first save is held back, so the second press always comes while it is on its way.
            let answerSave;
            const answered = new Promise(resolve => { answerSave = resolve; });
            await page.route(url => url.pathname.endsWith('/table'), async route => {
                await answered;
                await route.continue();
            }, { times: 1 });
            const firstSave = page.waitForRequest(r => r.url().includes('/table') && r.method() === 'PUT');
            await press(page, nsfwToggle, phone);
            await firstSave;
            await expect(nsfwToggle).toHaveAttribute('aria-checked', 'true');
            await expect(goonerToggle).toHaveAttribute('aria-checked', 'false');
            const secondSave = page.waitForRequest(r => r.url().includes('/table') && r.method() === 'PUT');
            await press(page, goonerToggle, phone);
            await expect(nsfwToggle).toHaveAttribute('aria-checked', 'true');
            await expect(goonerToggle).toHaveAttribute('aria-checked', 'true');
            answerSave();
            expect((await secondSave).postDataJSON().story).toMatchObject({ nsfwMode: true, goonerMode: true });
            await press(page, nsfwToggle, phone);
            await expect(nsfwToggle).toHaveAttribute('aria-checked', 'false');
            await expect(goonerToggle).toHaveAttribute('aria-checked', 'true');

            // Scene focus + 3 switches.
            await studioStory.locator('[data-bk-story-focus]').selectOption('everydayMagic');
            await expect(studioStory.locator('[data-bk-story-focus]')).toHaveValue('everydayMagic');
            for (const sw of ['friction', 'warningSigns', 'callbacks']) {
                const swInput = studioStory.locator(`[data-bk-story-switch="${sw}"]`);
                await press(page, swInput.locator('..'), phone);
                await expect(swInput).toBeChecked();
            }

            // Turn length + Dialogue depth: 20 exchanges means 40 spoken lines and lifts a shorter word target.
            const lengthSelect = studioStory.locator('[data-bk-story-pace="targetWords"]');
            const depthSelect = studioStory.locator('[data-bk-story-pace="minExchanges"]');
            const paceNote = studioStory.locator('[data-bk-story-pace-note]');
            await expect(lengthSelect).toHaveValue('standard');
            await expect(depthSelect).toHaveValue('standard');
            await expect(paceNote).toHaveText('The Game Master sets the length of each turn.');
            const lengthSave = page.waitForRequest(r => r.url().includes('/table') && r.method() === 'PUT');
            await lengthSelect.selectOption('long');
            expect((await lengthSave).postDataJSON().story).toMatchObject({ targetWords: 500, minExchanges: 0 });
            const depthSave = page.waitForRequest(r => r.url().includes('/table') && r.method() === 'PUT');
            await depthSelect.selectOption('extended');
            expect((await depthSave).postDataJSON().story).toMatchObject({ targetWords: 500, minExchanges: 20 });
            await expect(paceNote).toHaveText('About 500 words. At least 20 exchanges means 40 spoken lines.');
            await lengthSelect.selectOption('custom');
            const customWords = studioStory.locator('[data-bk-story-pace="targetWords-custom"]');
            await expect(customWords).toBeVisible();
            const customSave = page.waitForRequest(r => r.url().includes('/table') && r.method() === 'PUT');
            await customWords.fill('300');
            await customWords.blur();
            expect((await customSave).postDataJSON().story).toMatchObject({ targetWords: 300, minExchanges: 20 });
            await expect(paceNote).toHaveText('About 400 words. Raised to fit the exchanges. At least 20 exchanges means 40 spoken lines.');
            await expect(lengthSelect).toHaveValue('custom');
            await settle(page);
            await lengthSelect.scrollIntoViewIfNeeded();
            await saveShot(page, `${device}-story-turn-length`);

            // Write for me: Off / Brief reactions / Full character save to the campaign table.
            await openStudioTab(page, 'table', phone);
            const personaSelect = page.locator(`${ROOT} #bk-studio-persona-mode`);
            await expect(personaSelect).toBeVisible();
            for (const mode of ['full', 'brief', 'off']) {
                const modeSave = page.waitForRequest(r => r.url().includes('/table') && r.method() === 'PUT');
                await personaSelect.selectOption(mode);
                expect((await modeSave).postDataJSON()).toMatchObject({ personaMode: mode, writeForPlayer: mode !== 'off' });
                await expect(personaSelect).toHaveValue(mode);
                await settle(page);
                await personaSelect.scrollIntoViewIfNeeded();
                await saveShot(page, `${device}-write-for-me-${mode}`);
            }
            await openStudioTab(page, 'notes', phone);
            await expect(studioStory).toBeVisible();

            // Layout + touch targets + screenshot of Story & prose panel open.
            await settle(page);
            expect(await layoutProblems(page, { phone })).toEqual([]);
            if (phone) {
                expect(await touchTargetProblems(page, `${ROOT} [data-bk-group="story"] .bk-story-controls`)).toEqual([]);
            }
            await saveShot(page, `${device}-story-controls`);

            // 3. 9 editable tones: select up to 2, verify 3rd-tap announcement, campaign-only vs "Save as my default".
            const comedyChip = studioStory.locator('[data-bk-story-tone="comedy"]');
            const angstChip = studioStory.locator('[data-bk-story-tone="angst"]');
            const fluffChip = studioStory.locator('[data-bk-story-tone="fluff"]');

            await press(page, comedyChip, phone);
            await expect(comedyChip).toHaveAttribute('aria-pressed', 'true');
            await expect(comedyChip).toContainText('Main');

            await press(page, angstChip, phone);
            await expect(angstChip).toHaveAttribute('aria-pressed', 'true');
            await expect(angstChip).toContainText('Second');

            // 3rd tap keeps existing 2 active and announces the cap.
            await press(page, fluffChip, phone);
            await expect(fluffChip).toHaveAttribute('aria-pressed', 'false');
            await expect(studioStory.locator('.bk-story-status')).toContainText('Two tones are on. Turn one off to choose another.');

            // Open Tone instructions editor drawer -> Edit Comedy -> Save for this story ONLY.
            const editorDrawer = studioStory.locator('[data-bk-story-editor]');
            await press(page, editorDrawer.locator('> summary'), phone);
            const editToneSelect = editorDrawer.locator('[data-bk-story-edit-tone]');
            const toneTextarea = editorDrawer.locator('[data-bk-story-tone-text]');
            await expect(toneTextarea).toBeVisible();
            await editToneSelect.selectOption('comedy');
            const campaignOnlyInstruction = `Keep ${device} comedy crisp with dry tavern timing.`;
            await toneTextarea.fill(campaignOnlyInstruction);
            await press(page, editorDrawer.locator('[data-bk-story-action="save-campaign"]'), phone);
            await expect(studioStory.locator('.bk-story-status')).toContainText('Saved for this story; applies from the next turn.');

            const afterCampaignSave = await fetchBkSettings(page);
            expect(afterCampaignSave.values?.toneInstructionDefaults?.comedy).toBeUndefined();

            // Edit Angst -> Save as my default.
            await editToneSelect.selectOption('angst');
            const accountDefaultInstruction = `Hold the unspoken ${device} pause until a quiet glance breaks it.`;
            await toneTextarea.fill(accountDefaultInstruction);
            await editorDrawer.scrollIntoViewIfNeeded();
            await settle(page);
            await saveShot(page, `${device}-tones-editor`);
            await press(page, editorDrawer.locator('[data-bk-story-action="save-default"]'), phone);
            await expect(studioStory.locator('.bk-story-status')).toContainText('Angst saved as your default for future campaigns.');

            const afterDefaultSave = await fetchBkSettings(page);
            expect(afterDefaultSave.values?.toneInstructionDefaults?.angst).toBe(accountDefaultInstruction);

            // Contrast checks across Calico default, Mint Glass (pale), and Plum Wine (dark) on desktop.
            if (!phone) {
                try {
                    expect(await contrastProblems(page)).toEqual([]);
                    await useAccent(page, MINT);
                    expect(await contrastProblems(page)).toEqual([]);
                    await useAccent(page, PLUM);
                    expect(await contrastProblems(page)).toEqual([]);
                } finally {
                    await useAccent(page, null);
                }
            }

            // 4. Mid-turn toggle safety: toggle NSFW Mode ON while a turn is actively generating.
            await closeStudio(page, phone);
            const promptsBeforeMidTurn = seenPrompts.length;
            delayNextTurnMs = 2500;
            await chooseBest(page, phone);

            // Immediately open Studio -> Notes and toggle NSFW Mode ON while turn is in flight.
            const liveStory = await openStoryControlsInStudio(page, phone);
            const liveNsfw = liveStory.locator('[data-bk-story-toggle="nsfwMode"]');
            await press(page, liveNsfw, phone);
            await expect(liveNsfw).toHaveAttribute('aria-checked', 'true');
            await closeStudio(page, phone);

            // In-flight turn MUST finish cleanly without abort/error banner.
            await expect.poll(() => seenPrompts.length, { timeout: 30000 }).toBeGreaterThan(promptsBeforeMidTurn);
            await waitForChoices(page);
            await expect(page.locator(`${ROOT} .bk-error`)).toHaveCount(0);

            // Trigger one more turn and verify the new prompt includes NSFW Mode + Gooner Mode + Everyday magic!
            const promptsBeforeNext = seenPrompts.length;
            await chooseBest(page, phone);
            await expect.poll(() => seenPrompts.length, { timeout: 30000 }).toBeGreaterThan(promptsBeforeNext);
            await waitForChoices(page);
            const turnPrompts = seenPrompts.slice(promptsBeforeNext).join('\n');
            expect(turnPrompts).toContain('NSFW Mode');
            expect(turnPrompts).toContain('Gooner Mode');
            expect(turnPrompts).toContain('Everyday magic');

            // 5. Return to Hall -> New Game -> Step 4: fresh campaign starts with NSFW/Gooner OFF + saved Angst default loaded, Comedy stays built-in!
            await press(page, page.locator(`${ROOT} .bk-topbar .bk-back`), phone);
            await expect(page.locator(`${ROOT} .bk-new-game`)).toBeVisible({ timeout: 15000 });
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await goToSetupStep(page, 'rules', phone);

            const freshDrawer = page.locator(`${ROOT} [data-bk-setup-extra="story"]`);
            await press(page, freshDrawer.locator('> summary'), phone);
            const freshStory = freshDrawer.locator('.bk-story-controls');
            await expect(freshStory.locator('[data-bk-story-toggle="nsfwMode"]')).toHaveAttribute('aria-checked', 'false');
            await expect(freshStory.locator('[data-bk-story-toggle="goonerMode"]')).toHaveAttribute('aria-checked', 'false');
            await expect(freshStory.locator('[data-bk-story-focus]')).toHaveValue('none');
            for (const sw of ['friction', 'warningSigns', 'callbacks']) {
                await expect(freshStory.locator(`[data-bk-story-switch="${sw}"]`)).not.toBeChecked();
            }
            await expect(freshStory.locator('[data-bk-story-tone][aria-pressed="true"]')).toHaveCount(0);

            // Saved Angst default IS loaded; campaign-only Comedy edit did NOT leak.
            const freshEditor = freshStory.locator('[data-bk-story-editor]');
            await press(page, freshEditor.locator('> summary'), phone);
            await freshEditor.locator('[data-bk-story-edit-tone]').selectOption('angst');
            await expect(freshEditor.locator('[data-bk-story-tone-text]')).toHaveValue(accountDefaultInstruction);
            await freshEditor.locator('[data-bk-story-edit-tone]').selectOption('comedy');
            await expect(freshEditor.locator('[data-bk-story-tone-text]')).not.toHaveValue(campaignOnlyInstruction);
        } finally {
            app.provider.mode.reply = previousReply;
        }
    });
}

test('story & prose controls on real Linux WebKit phone (393x852, iOS Safari inferred)', async ({ app }) => {
    test.setTimeout(300000);
    let seq = 0;
    const seenPrompts = [];
    const previousReply = app.provider.mode.reply;
    app.provider.mode.reply = body => buildStoryReply(body, ++seq, seenPrompts);

    const browser = await webkit.launch();
    const context = await browser.newContext({
        ...IPHONE_SAFARI_CONTEXT,
        baseURL: app.url,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
        viewport: { width: 393, height: 852 },
    });
    const pageErrors = [];
    try {
        await installIPhoneSafari(context, { standalone: false });
        const csrf = await (await context.request.get('/csrf-token', { headers: { Connection: 'close' } })).json();
        const headers = { 'X-CSRF-Token': csrf.token, Connection: 'close' };
        const login = await context.request.post('/api/users/login', { headers, data: { handle: 'default-user', password: '' } });
        expect(login.ok()).toBe(true);

        const page = await context.newPage();
        page.setDefaultTimeout(25000);
        page.on('pageerror', error => pageErrors.push(error?.message || String(error)));
        await page.route('**/api/server-admin/status', route => route.fulfill({ json: { repository: { isRepo: false } } }));
        await page.addInitScript(() => window.addEventListener('neconyan:ready', () => { window.bkWebKitReady = true; }, { once: true }));
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
        await page.waitForFunction(() => window.bkWebKitReady === true, undefined, { timeout: 60000 });
        const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await skip.isVisible()) {
            await skip.click();
            await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0);
        }
        await page.addStyleTag({
            content: [
                '#nn-update-toast, #toast-container { display: none; }',
                'body > :not(#bk-root), body > :not(#bk-root) * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }',
            ].join('\n'),
        });
        await applyIOSOnlyCss(page);

        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), true);
        await goToSetupStep(page, 'character', true);
        await page.locator('#bk-setup-name').fill('Wren Hollis');
        await goToSetupStep(page, 'terms', true);
        await press(page, page.locator('#bk-setup-accept'), true);
        await press(page, page.locator(`${ROOT} .bk-begin`), true);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        const wkStory = await openStoryControlsInStudio(page, true);
        const wkNsfw = wkStory.locator('[data-bk-story-toggle="nsfwMode"]');
        await press(page, wkNsfw, true);
        await expect(wkNsfw).toHaveAttribute('aria-checked', 'true');
        await wkStory.locator('[data-bk-story-focus]').selectOption('keepsakes');
        await press(page, wkStory.locator('[data-bk-story-switch="callbacks"]').locator('..'), true);
        await press(page, wkStory.locator('[data-bk-story-tone="whimsy"]'), true);
        await press(page, wkStory.locator('[data-bk-story-tone="dryWit"]'), true);
        await settle(page);

        expect(pageErrors).toEqual([]);
        expect(await layoutProblems(page, { phone: true })).toEqual([]);
        expect(await touchTargetProblems(page, `${ROOT} [data-bk-group="story"] .bk-story-controls`)).toEqual([]);
        await saveShot(page, 'webkit-phone-story-controls');
    } finally {
        app.provider.mode.reply = previousReply;
        await context.close();
        await browser.close();
    }
});
