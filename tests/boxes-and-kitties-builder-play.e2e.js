/* global document, MutationObserver, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, LIVE_SETTINGS, buildFile, importBuild, openBuild, scripted, stepOf } from './boxes-and-kitties-builder-e2e-fixture.js';

// Playing a campaign build (milestone M8) with a mocked provider. From the builder: every part is
// written, so the bar reads 'Play'; Play opens Setup at step 2 with the build's Game Master and
// Table choices, and Begin sets the table with no world-writing request. From Mine: a build missing
// its loot plays from its card, only the loot is written, and the card then says how often it was
// played. The build itself is never used up.

test.describe.configure({ mode: 'serial' });

const KEPT = 'The hedge gate creaks at dusk and Sir Hesketh Marr waits beside you, a crown of thistles cold in his gauntlet.';
const WORLD_PROMPT = /You are building a .* adventure\./;

/** The builder's scripted replies, plus the loot worldgen writes for a partial build. */
function provider() {
    const script = scripted();
    const prompts = [];
    const reply = async body => {
        const { prompt } = stepOf(body);
        prompts.push(prompt);
        const loot = /Keys: "items" \(exactly (\d+) names/.exec(prompt);
        if (loot) {
            const items = Array.from({ length: Number(loot[1]) }, (_, i) => `Thornwood find ${i + 1}`);
            return { id: 'bk-loot', object: 'chat.completion', model: 'mewmory-writer', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ items }) }, finish_reason: 'stop' }] };
        }
        return script.reply(body);
    };
    return { prompts, reply, worldCalls: () => prompts.filter(prompt => WORLD_PROMPT.test(prompt)) };
}

async function toBegin(page, phone) {
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    const begin = page.locator(`${ROOT} .bk-begin`);
    await expect(begin).toBeEnabled();
    return begin;
}

for (const device of ['phone', 'desktop']) {
    test(`play a campaign build from the builder and from Mine on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const mock = provider();
        app.provider.mode.reply = mock.reply;
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        await openMode(page);

        // A complete build with a kept opening and its Table choices.
        const title = `Crown Road ${device}`;
        const file = buildFile(title, { complete: true });
        file.parts.opening = { value: { direction: 'Start at the hedge gate.', pinned: { text: KEPT } }, status: 'edited' };
        file.setup = { gm: 'bella', gmInStory: true, tier: 'feral', length: 'short', webSearch: 'off' };
        const made = await importBuild(page, file);
        await openBuild(page, title, phone);
        const primary = page.locator(`${BUILDER} .bk-bld-primary`);
        await expect(primary).toHaveText('Play');
        await settle(page);
        await screenshot(page, info, `after-${device}-builder-play-bar`);

        // Play: Setup at step 2, filled in from the build and still editable.
        await press(page, primary, phone);
        await expect(page.locator(BUILDER)).toHaveCount(0);
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='gm']`)).toHaveAttribute('aria-current', 'step');
        await expect(page.locator(`${ROOT} .bk-gm-card[data-bk-gm='bella']`)).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#bk-setup-gm-story')).toBeChecked();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-play-setup`);
        await press(page, page.locator(`${ROOT} .bk-setup .bk-asset-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-ws-row`).first()).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-ws-head .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await goToSetupStep(page, 'story', phone);
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='story']`)).toHaveAttribute('aria-current', 'step');
        await expect(page.locator(`${ROOT} .bk-scn-gallery [data-bk-scn-tab='mine']`)).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-build-id='${made.id}']`)).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-scn-gallery .bk-scn-pick[aria-checked='true']`)).toHaveCount(0);
        await goToSetupStep(page, 'gm', phone);
        await goToSetupStep(page, 'rules', phone);
        await expect(page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='feral']`)).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`)).toHaveAttribute('aria-checked', 'true');
        const begin = await toBegin(page, phone);
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText(`Scenario: ${title}`);
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Game Master: Bella');
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Starting ally: Sir Hesketh Marr (');
        await settle(page);
        await screenshot(page, info, `after-${device}-builder-play-terms`);
        await press(page, begin, phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await waitForChoices(page);
        // A complete build writes no world, and the kept opening is the first scene word for word.
        expect(mock.worldCalls()).toEqual([]);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toContainText(KEPT);
        await settle(page);
        await screenshot(page, info, `after-${device}-builder-play-table`);
        let saved = (await (await page.request.get(`/api/boxes-and-kitties/builds/${made.id}`)).json()).build;
        expect(saved.plays).toHaveLength(1);
        expect(saved.revision).toBe(made.revision);

        // From Mine: a build without its loot plays from its card; only the loot is written.
        const partial = buildFile(`Thorn Pass ${device}`, { complete: true });
        delete partial.parts.loot;
        const second = await importBuild(page, partial);
        await press(page, page.locator(`${ROOT} .bk-table-view .bk-back`).filter({ visible: true }).first(), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery [data-bk-scn-tab='mine']`), phone);
        const cards = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-bk-source='build']`);
        const played = cards.filter({ hasText: title });
        await expect(played.locator('[data-bk-build-progress]')).toHaveText('Ready to play. Played once');
        const card = cards.filter({ hasText: `Thorn Pass ${device}` });
        await expect(card.locator('[data-bk-build-progress]')).toHaveText('In progress: 11 of 12 parts');
        await card.scrollIntoViewIfNeeded();
        // A tap leaves hover where it landed; keep it off the card for the picture.
        await page.mouse.move(0, 0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-play-card`);
        await press(page, card.locator('[data-bk-build-play]'), phone);
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='gm']`)).toHaveAttribute('aria-current', 'step');
        const labels = [];
        await page.exposeFunction(`noteLabel${device}`, text => labels.push(text));
        await page.evaluate(name => {
            const node = document.querySelector('#bk-root .bk-world-progress');
            new MutationObserver(() => window[name](node.textContent.trim())).observe(node, { subtree: true, childList: true, characterData: true });
        }, `noteLabel${device}`);
        const again = await toBegin(page, phone);
        await press(page, again, phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await waitForChoices(page);
        expect(mock.worldCalls().map(prompt => /Name the things the player can find/.test(prompt))).toEqual([true]);
        expect(labels.some(text => /^Writing the rest of the world/.test(text))).toBe(true);
        saved = (await (await page.request.get(`/api/boxes-and-kitties/builds/${second.id}`)).json()).build;
        expect(saved.plays).toHaveLength(1);
        expect(saved.parts.loot.status).toBe('empty');
    });
}
