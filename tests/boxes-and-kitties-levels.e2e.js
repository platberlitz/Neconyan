/* global document, getComputedStyle, window */
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, chooseBest, contrastProblems, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, openMode, openSetupExtra, press, screenshot, settle, tableState, takeAdvance, useAccent, useStyle, useTheme, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { commitEvents, listLiveCampaignIds, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';

// Level-ups in play (plan 9.6 and 9.8) at 393x852 with touch and at 1280x900, with no model
// connected so every turn takes the template narration: Setup's Levelling choice, the card
// after a mid-act level, the sheet's level and marks row, and the act break's level header.
// The marks for the first level are seeded straight into the log (one 'mystery solved'
// milestone, two marks at Fast pace); the level, its grants, the card and everything after
// come from ordinary play.

async function showTab(page, phone, id) {
    if (!phone) return;
    await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='${id}']`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', id);
}

function campaignRoot(app) {
    return featureRoot(path.join(app.dataRoot, 'default-user'));
}

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';
    test(`a level gained mid-act shows its card after the reply, then the sheet and the act break show the level on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await beginCampaign(page, {
            phone,
            tier: 'housecat',
            beforeBegin: async () => {
                await goToSetupStep(page, 'rules', phone);
                await openSetupExtra(page, 'levels', phone);
                const group = page.locator(`${ROOT} [data-bk-group='levelling'].bk-options`);
                await expect(group.locator('[aria-checked=\'true\']')).toHaveAttribute('data-bk-option', 'standard');
                await page.locator(`${ROOT} [data-bk-setup-extra='levels']`).evaluate((node, block) => node.scrollIntoView({ block }), phone ? 'start' : 'center');
                await settle(page);
                expect(await layoutProblems(page)).toEqual([]);
                await screenshot(page, info, `after-${device}-setup-levelling`);
                await press(page, group.locator('[data-bk-option=\'fast\']'), phone);
                await expect(group.locator('[data-bk-option=\'fast\']')).toHaveAttribute('aria-checked', 'true');
            },
        });
        const title = await page.locator(`${ROOT} .bk-topbar-title`).textContent();
        const root = campaignRoot(app);
        const [id] = listLiveCampaignIds(root);
        const begun = loadCampaign(root, id).state;
        expect(begun.levels).toMatchObject({ pace: 'fast', level: 1, marks: 0 });

        // Seed the marks for level 2, then come back to the campaign so the table holds the fresh state.
        commitEvents(root, id, begun, [{ type: 'milestone.reached', turn: begun.turn, data: { kind: 'mystery-solved', marks: 2, ref: 'e2e-seed', turn: begun.turn } }]);
        await press(page, page.locator(`${ROOT} .bk-table-view .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-hall .bk-card`, { hasText: title.trim() }).first(), phone);
        await expect(page.locator(`${ROOT} .bk-topbar-title`)).toHaveText(title, { timeout: 30000 });
        await waitForChoices(page);
        await expect(page.locator(`${ROOT} .bk-levelup`)).toHaveCount(0);

        // A fast reply can finish while the dice still cover the table.
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.evaluate(() => {
            document.body.classList.remove('reduced-motion');
            const root = document.getElementById('bk-root');
            root.dataset.bkPerf = 'balanced';
            const observer = new window.MutationObserver(() => {
                if (root.querySelector('.bk-theatre')) root.dataset.sawDice = 'true';
                if (root.querySelector('.bk-levelup')) {
                    root.dataset.cardBehindDice = String(Boolean(root.querySelector('.bk-theatre')));
                    observer.disconnect();
                }
            });
            observer.observe(root, { childList: true, subtree: true });
        });
        await chooseBest(page, phone);
        const card = page.locator(`${ROOT} .bk-levelup`);
        await expect(card).toBeVisible({ timeout: 30000 });
        await expect(page.locator(ROOT)).toHaveAttribute('data-saw-dice', 'true');
        await expect(page.locator(ROOT)).toHaveAttribute('data-card-behind-dice', 'false');
        expect((await tableState(page)).phase).not.toBe('narrating');
        await expect(card.locator('#bk-levelup-title')).toHaveText('Level 2');
        await expect(card).toContainText('You solved a mystery');
        await expect(card).toContainText(/\+\d+, now \d+/);
        await expect(card.locator('button')).toBeFocused();
        const box = await card.evaluate(node => {
            const rect = node.getBoundingClientRect();
            const button = node.querySelector('button').getBoundingClientRect();
            return {
                left: Math.round(rect.left), right: Math.round(rect.right), bottom: Math.round(rect.bottom), width: Math.round(rect.width),
                centre: Math.round(rect.left + rect.width / 2), viewport: window.innerWidth, height: window.innerHeight,
                button: Math.round(button.height), overflow: document.documentElement.scrollWidth > window.innerWidth,
                motion: getComputedStyle(node).transitionDuration,
            };
        });
        if (phone) {
            expect(box.left).toBe(0);
            expect(box.right).toBe(box.viewport);
            expect(box.bottom).toBe(box.height);
        } else {
            expect(box.width).toBe(520);
            expect(Math.abs(box.centre - box.viewport / 2)).toBeLessThanOrEqual(1);
        }
        expect(box.button).toBeGreaterThanOrEqual(44);
        // The card appears without motion, so there is nothing for reduced motion to turn off.
        expect(box.motion).toBe('0s');
        expect(box.overflow).toBe(false);
        await settle(page);
        await screenshot(page, info, `after-${device}-level-up-card`);
        if (!phone) {
            // The desktop sheet and the last roll are visible behind the level card.
            for (const [style, theme] of [['windows-98', 'Neconyan Calico'], ['windows-98', 'Neconyan Calico Dark'], ['windows-xp', 'Neconyan Calico Dark']]) {
                await useStyle(page, style);
                await useTheme(page, theme);
                await useAccent(page, 'rgba(110,231,183,1)');
                await settle(page);
                await expect(page.locator(`${ROOT} .bk-vt-track`).first()).toBeVisible();
                expect(await contrastProblems(page), `${style}, ${theme}`).toEqual([]);
            }
        } else {
            // Clean Minimal has see-through buttons, so these two are read against the dark pager bar.
            const pager = ['.bk-relog-btn', '.bk-to-choices-btn'];
            await useStyle(page, 'clean-minimal');
            await useTheme(page, 'Neconyan Calico');
            await settle(page);
            for (const selector of pager) await expect(page.locator(`${ROOT} ${selector}`)).toBeVisible();
            expect(await contrastProblems(page, { text: pager }), 'clean-minimal').toEqual([]);
        }
        await useStyle(page, 'calico');
        await useTheme(page, 'Neconyan Calico Dark');
        await settle(page);
        await page.keyboard.press('Escape');
        await expect(card).toHaveCount(0);
        if (!phone) {
            // Windows 98 fills a quiet button under the pointer with some of the accent; its label stays readable.
            await useStyle(page, 'windows-98');
            await useAccent(page, 'rgba(110,231,183,1)');
            await page.locator(`${ROOT} .bk-storyteller-settings`).hover();
            await settleCssTransitions(page);
            expect(await contrastProblems(page, { text: ['.bk-storyteller-settings'] }), 'windows-98 quiet button').toEqual([]);
            await useStyle(page, 'calico');
            await useTheme(page, 'Neconyan Calico Dark');
            await settle(page);
        }

        // The sheet shows the new level and the marks towards the next.
        await showTab(page, phone, 'sheet');
        const level = page.locator(`${ROOT} [data-bk-widget='persona-sheet'] [data-bk-widget='level']`);
        await expect(level).toHaveText(/^\d of 2 marks to level 3/);
        await expect(page.locator(`${ROOT} [data-bk-widget='persona-sheet'] .bk-section-title`).first()).toHaveText('Level 2');
        await page.locator(`${ROOT} [data-bk-widget='persona-sheet']`).evaluate(node => node.scrollIntoView({ block: 'start' }));
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-sheet-level`);
        await showTab(page, phone, 'story');

        // Play on to the end of act 1: the act break carries the act-end level in its banner, on one screen.
        for (let step = 0; step < 20; step++) {
            const now = await waitForChoices(page);
            // Another level on the way (a milestone in play) shows its own card first.
            if (await card.count()) await press(page, card.locator('button'), phone);
            if (now.offers) break;
            await chooseBest(page, phone);
        }
        await goToChoicesPage(page, phone);
        const header = page.locator(`${ROOT} .bk-act-break .bk-act-banner .bk-act-level`);
        await expect(header).toHaveText(/^Level \d/);
        await expect(card).toHaveCount(0);
        const state = loadCampaign(root, id).state;
        expect(await header.textContent()).toContain(`Level ${state.levels.level}`);
        expect(state.levels.history.at(-1)).toMatchObject({ atActEnd: true, act: 1 });
        await page.locator(`${ROOT} .bk-act-break`).evaluate(node => node.scrollIntoView({ block: 'start' }));
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-act-break-level`);

        // Level 3 holds a power upgrade (plan 9.5): the sheet's button opens the pick, outside any battle.
        expect(state.levels.pendingPowerUpgrades).toBe(1);
        const cardsBefore = state.powers.cards;
        await showTab(page, phone, 'sheet');
        const upgradeButton = page.locator(`${ROOT} [data-bk-power-upgrade]`);
        await upgradeButton.scrollIntoViewIfNeeded();
        expect(await upgradeButton.evaluate(node => Math.round(node.getBoundingClientRect().height))).toBeGreaterThanOrEqual(44);
        await press(page, upgradeButton, phone);
        const pick = page.locator(`${ROOT} .bk-levelup[aria-labelledby='bk-upgrade-title']`);
        await expect(pick).toBeVisible();
        await expect(pick.locator('#bk-upgrade-title')).toHaveText('Upgrade a power');
        await expect(pick).not.toContainText('null');
        const powers = pick.locator('.bk-option');
        expect(await powers.count()).toBeGreaterThan(0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator(`${ROOT} .bk-right-inner`).evaluate(node => { node.scrollTop = 0; });
        await settle(page);
        await screenshot(page, info, `after-${device}-power-upgrade-powers`);
        await press(page, powers.first(), phone);
        const options = pick.locator('.bk-option[data-bk-upgrade]');
        expect(await options.count()).toBeGreaterThan(0);
        expect(Math.min(...await options.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().height))))).toBeGreaterThanOrEqual(44);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator(`${ROOT} .bk-right-inner`).evaluate(node => { node.scrollTop = 0; });
        await settle(page);
        await screenshot(page, info, `after-${device}-power-upgrade-options`);
        await press(page, options.first(), phone);
        await expect(pick).toHaveCount(0);
        await expect(upgradeButton).toHaveCount(0, { timeout: 30000 });
        const upgraded = loadCampaign(root, id).state;
        expect(upgraded.levels.pendingPowerUpgrades).toBe(0);
        expect(upgraded.levels.powerUpgrades).toBe(1);
        expect(upgraded.powers.cards).not.toEqual(cardsBefore);
        await showTab(page, phone, 'story');
        await takeAdvance(page, phone);
    });
}
