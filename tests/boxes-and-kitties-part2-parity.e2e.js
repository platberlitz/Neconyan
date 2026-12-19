/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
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

// Part 2 Standard Prose, Banned Names, Trope Guard & Rich Agent Panel Parity E2E.
// Checks Setup Step 4 + Table Studio controls, Trope Guard Verdict card,
// speaker bubble head-and-shoulders crop, Visual Map / Vitals / Cast / Journal
// panels, and contrast across Calico default, Mint Glass (pale) and Plum Wine (dark).

test.describe.configure({ mode: 'serial' });

const MINT = 'rgba(110, 231, 183, 1)';
const PLUM = 'rgba(126, 34, 206, 1)';
const SCREENS_DIR = process.env.BK_PART2_SCREENS_DIR || '';

async function saveShot(page, name) {
    if (!SCREENS_DIR) return;
    fs.mkdirSync(SCREENS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENS_DIR, `${name}.png`), fullPage: false });
}

function firstSpeakerId(prompt) {
    const match = prompt.match(/SPEAKERS:\s*([^\n]+)/);
    if (!match) return null;
    const entry = match[1].match(/([a-z0-9][a-z0-9_-]*)\s*\(/i);
    if (!entry) return null;
    return entry[1] === 'pc' ? null : entry[1];
}

function makeCompletion(body, content, index) {
    return {
        id: `bk-part2-${index}`,
        object: 'chat.completion',
        model: body?.model || MODEL,
        choices: [{
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop',
        }],
    };
}

function buildPart2Reply(body, index) {
    const prompt = (body?.messages || []).map(message => String(message?.content || '')).join('\n');
    if (/Fresh pivots:|## Verdict format/i.test(prompt)) {
        return makeCompletion(body, [
            'Verdict: Close',
            'Caught: None',
            'At risk: Slow-burn corridor hesitation could stretch the reveal.',
            'Fresh pivots: Let the locksmith interrupt with the wrong key ring; Put the clock chime ahead of schedule.',
        ].join('\n'), index);
    }
    const npc = firstSpeakerId(prompt);
    if (/Open the story\./.test(prompt)) {
        const lines = [
            '@narrate: Brass lanterns swing softly over the rain-slick cobbles while the brass lockplate clicks open.',
            npc ? `@say ${npc} (pleased): "Mind the wet step by the cellar gate, traveller."` : '@narrate: Warm tea steams beside the rolled parchment map.',
        ];
        return makeCompletion(body, lines.join('\n'), index);
    }
    if (/Narrate this turn:/.test(prompt)) {
        const mustShowMatch = prompt.match(/MUST SHOW:\s*([^\n]+)/);
        const mustShow = mustShowMatch ? mustShowMatch[1].trim() : 'The move resolves cleanly.';
        const lines = [
            `@narrate: ${mustShow} Coal smoke drifts past the arched doorway as the latch catches.`,
            npc ? `@say ${npc} (smug): "Clean work. Keep that lantern steady."` : '@narrate: The brass hinges settle into quiet balance.',
        ];
        return makeCompletion(body, lines.join('\n'), index);
    }
    return makeCompletion(body, '{}', index);
}

async function showTab(page, phone, id) {
    if (!phone) return;
    await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab="${id}"]`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', id);
    await settle(page);
}

async function openTrackerTab(page, name, phone) {
    await showTab(page, phone, 'journal');
    const tab = page.locator(`${ROOT} .bk-log-tab[data-bk-log-tab="${name}"]`).first();
    if (await tab.isVisible()) {
        await tab.scrollIntoViewIfNeeded();
        await press(page, tab, phone);
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await settle(page);
    }
}

for (const device of ['phone', 'desktop']) {
    test(`part 2 controls, verdict card, portrait crop, and rich panels work on ${device}`, async ({ app }) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        let seq = 0;
        const previousReply = app.provider.mode.reply;
        app.provider.mode.reply = body => buildPart2Reply(body, ++seq);
        try {
            const { page } = await openAccount(app, { phone, activeConnection: true });
            await openMode(page);

            // 1. Setup Step 4: Prose & Trope Guard controls inside collapsed drawers.
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
            await goToSetupStep(page, 'character', phone);
            await page.locator('#bk-setup-name').fill('Tamsin Reed');
            await goToSetupStep(page, 'rules', phone);

            // Confirm Step 4 stays compact before expanding drawers on phone.
            if (phone) {
                const step4Height = await page.locator(`${ROOT} .bk-page[data-bk-active='true'] .bk-setup-step`).evaluate(node => node.getBoundingClientRect().height);
                expect(step4Height).toBeLessThanOrEqual(1278);
            }

            // Expand Prose drawer and verify defaults (90 names on, Swift polish off).
            const proseDrawer = page.locator(`${ROOT} [data-bk-setup-extra="prose"]`);
            await press(page, proseDrawer.locator('> summary'), phone);
            await expect(proseDrawer.locator('.bk-prose-controls')).toBeVisible();
            await press(page, proseDrawer.locator('details > summary').first(), phone);
            const banChecks = proseDrawer.locator('.bk-prose-extra input[type="checkbox"]');
            await expect(banChecks.nth(0)).toBeChecked();
            await expect(banChecks.nth(1)).toBeChecked();

            // Expand Trope Guard drawer, enable it, click a preset chip.
            const tgDrawer = page.locator(`${ROOT} [data-bk-setup-extra="trope-guard"]`);
            await press(page, tgDrawer.locator('> summary'), phone);
            await expect(tgDrawer.locator('.bk-tg-controls')).toBeVisible();
            await expect(tgDrawer.locator('.bk-tg-presets-label')).toContainText('Quick add to');
            await press(page, tgDrawer.locator('input.bk-tg-enabled-input'), phone);
            await press(page, tgDrawer.locator('.bk-tg-preset-chip').first(), phone);
            await expect(tgDrawer.locator('textarea.bk-tg-list-input')).toHaveAttribute('placeholder', 'One trope per line');

            await goToSetupStep(page, 'terms', phone);
            await press(page, page.locator('#bk-setup-accept'), phone);
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await waitForChoices(page);
            await settle(page);

            // 2. Verify speaker bubble portrait framing (sprites focus upper head via focal vars or 50% 6%; portraits frame head-and-shoulders at 50% 15%).
            const cropCheck = await page.evaluate(() => {
                const imgs = [...document.querySelectorAll('#bk-root .bk-bubble-portrait')];
                return imgs.map(img => {
                    const style = window.getComputedStyle(img);
                    return {
                        kind: img.dataset.bkKind || 'portrait',
                        fit: style.objectFit,
                        pos: style.objectPosition,
                        focalX: style.getPropertyValue('--bk-focal-x').trim(),
                        focalY: style.getPropertyValue('--bk-focal-y').trim(),
                    };
                });
            });
            expect(cropCheck.length).toBeGreaterThan(0);
            for (const entry of cropCheck) {
                expect(entry.fit).toBe('cover');
                if (entry.kind === 'sprite') {
                    const expectedX = entry.focalX || '50%';
                    const expectedY = entry.focalY || '6%';
                    expect(entry.pos).toBe(`${expectedX} ${expectedY}`);
                    expect(Number.parseFloat(expectedY)).toBeLessThanOrEqual(15);
                } else {
                    expect(entry.pos).toBe('50% 15%');
                }
            }

            await saveShot(page, `${device}-bubble`);

            // Advance to last beat so the Trope Guard Verdict card is visible on the active page.
            const nextBtn = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
            const activeTg = page.locator(`${ROOT} .bk-page[data-bk-active="true"] .bk-tg`);
            for (let step = 0; step < 6; step++) {
                if (await activeTg.isVisible()) break;
                if (await nextBtn.isEnabled()) {
                    await press(page, nextBtn, phone);
                    await settle(page);
                } else {
                    break;
                }
            }
            await expect(activeTg).toBeVisible({ timeout: 10000 });
            await expect(activeTg.locator('.bk-tg-verdict')).toContainText('Close');
            await press(page, activeTg.locator('.bk-tg-summary'), phone);
            await settle(page);
            await saveShot(page, `${device}-bubble-trope`);
            expect(await layoutProblems(page, { phone })).toEqual([]);
            expect(await contrastProblems(page)).toEqual([]);

            // 3. Rich Panels: Sheet (Vitals), Map (Visual Map), Cast (NPC medallions), Journal.
            await showTab(page, phone, 'sheet');
            await expect(page.locator(`${ROOT} .bk-sheet .bk-vt-card`).first()).toBeVisible();
            await saveShot(page, `${device}-sheet`);
            expect(await layoutProblems(page, { phone })).toEqual([]);

            await openTrackerTab(page, 'map', phone);
            await expect(page.locator(`${ROOT} .bk-vm`)).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-vm-sheet`)).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-vm-compass`)).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-vm-card`).first()).toBeVisible();
            await saveShot(page, `${device}-map`);
            expect(await layoutProblems(page, { phone })).toEqual([]);

            await openTrackerTab(page, 'cast', phone);
            await expect(page.locator(`${ROOT} .bk-npc-panel`)).toBeVisible();
            await saveShot(page, `${device}-cast`);
            expect(await layoutProblems(page, { phone })).toEqual([]);

            await openTrackerTab(page, 'notes', phone);
            await expect(page.locator(`${ROOT} .bk-jr`)).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-jr-card`).first()).toBeVisible();

            // 4. Accent contrast sweep (Mint Glass pale + Plum Wine dark).
            try {
                await useAccent(page, MINT);
                expect(await contrastProblems(page)).toEqual([]);
                await useAccent(page, PLUM);
                expect(await contrastProblems(page)).toEqual([]);
            } finally {
                await useAccent(page, null);
            }

            // 5. Table Studio -> Notes tab shows Prose & Trope Guard controls.
            await showTab(page, phone, 'story');
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible();
            await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
            await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible();
            await openStudioTab(page, 'notes', phone);
            await expect(page.locator(`${ROOT} .bk-studio .bk-prose-controls`)).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-studio .bk-tg-controls`)).toBeVisible();
            await saveShot(page, `${device}-studio`);
            expect(await layoutProblems(page, { phone })).toEqual([]);
        } finally {
            app.provider.mode.reply = previousReply;
        }
    });
}
