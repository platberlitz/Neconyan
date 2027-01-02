/* global document, window, MutationObserver */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, currentTurnNumber, goToChoice, goToChoicesPage, layoutProblems, openAccount, openMode, playToEnd, press, screenshot, tableState, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// One whole campaign per device: start, reroll once, choose, see the ruling before the
// narration, take an act break, reach the ending and read the Chronicle. An ended campaign
// can be read again but never continued.

test.describe.configure({ mode: 'serial' });

// Phones open the sheet and journal as slide-up drawers over the stage; desktops show them side by side.
async function checkPanes(page, phone) {
    const sheet = page.locator(`${ROOT} .bk-sheet`);
    const choices = page.locator(`${ROOT} .bk-page--choices[data-bk-active='true'] .bk-choices`);
    const tableView = page.locator(`${ROOT} .bk-table-view`);
    const scrim = page.locator(`${ROOT} .bk-drawer-scrim`);
    await expect(page.locator(`${ROOT} .bk-tabs`)).toBeVisible({ visible: phone });
    if (!phone) {
        await expect(sheet).toBeVisible();
        return;
    }
    await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`), phone);
    await expect(tableView).toHaveAttribute('data-bk-drawer', 'sheet');
    await expect(sheet).toBeVisible();
    await expect(scrim).toBeVisible();
    await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='story']`), phone);
    await expect(tableView).toHaveAttribute('data-bk-drawer', 'closed');
    await expect(sheet).toBeHidden();
    await expect(scrim).toBeHidden();
    await expect(choices).toBeVisible();
}

for (const device of ['phone', 'desktop']) {
    test(`a campaign runs from the Hall to the Chronicle on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const { account, page } = await openAccount(app, { phone });
        await openMode(page);
        await expect(page.locator(`${ROOT} .bk-hall`)).toContainText('No campaigns in progress.');
        await screenshot(page, info, `${device}-core-hall`);

        await beginCampaign(page, { phone, tier: 'housecat', length: 'short' });
        await expect(page.locator(`${ROOT} .bk-tier-badge`)).toHaveText('Housecat');
        await expect(page.locator(`${ROOT} .bk-caption`)).toContainText('Game Master');
        await goToChoicesPage(page, phone);
        await expect(page.locator(`${ROOT} .bk-page--choices[data-bk-active='true'] .bk-choices`)).toContainText('What do you do?');
        expect(await layoutProblems(page)).toEqual([]);

        // One reroll on this tier, then the set is final for the turn.
        const reroll = page.locator(`${ROOT} .bk-reroll`);
        await expect(reroll).toHaveText('Reroll choices (1 left this turn)');
        const firstSet = await page.locator(`${ROOT} .bk-plaques .bk-plaque-text`).allTextContents();
        await press(page, reroll, phone);
        await waitForChoices(page);
        await goToChoicesPage(page, phone);
        await expect(reroll).toBeDisabled();
        await expect(reroll).toHaveText('Reroll spent');
        await expect(page.locator(`${ROOT} .bk-reroll-note`)).toHaveText('Reroll spent. These are your choices this turn.');
        expect(await page.locator(`${ROOT} .bk-plaques .bk-plaque-text`).allTextContents()).not.toEqual(firstSet);
        await screenshot(page, info, `${device}-core-reroll-spent`);

        // The ruling is announced before the narration of the same turn is drawn.
        await page.evaluate(() => {
            const root = document.querySelector('#bk-root');
            const order = [];
            window.bkOrder = order;
            const narrated = () => root.querySelectorAll('.bk-story .bk-entry:not(.is-pending) :is(.bk-narration, .bk-bubble)').length;
            const start = narrated();
            new MutationObserver(() => {
                const said = root.querySelector('.bk-announce')?.textContent || '';
                if (/target \d+, rolled \d+/.test(said) && !order.includes('ruling')) order.push('ruling');
                if (narrated() > start && !order.includes('narration')) order.push('narration');
            }).observe(root, { subtree: true, childList: true, characterData: true });
        });
        const before = await currentTurnNumber(page);
        const plaque = page.locator(`${ROOT} .bk-plaques .bk-plaque:not([data-bk-risk='deadly'])`).first();
        await goToChoice(page, plaque, phone);
        await press(page, plaque, phone);
        await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(before);
        await expect.poll(() => page.evaluate(() => window.bkOrder.join(' '))).toBe('ruling narration');
        const entry = page.locator(`${ROOT} .bk-story .bk-entry:not(.is-pending)`).first();
        expect(await entry.evaluate(node => {
            const tray = node.querySelector('.bk-tray');
            const narration = node.querySelector(':is(.bk-narration, .bk-bubble)');
            return Boolean(tray && narration && (tray.compareDocumentPosition(narration) & 4));
        })).toBe(true);
        await expect(entry.locator('.bk-final')).toHaveText('This result is final.');
        await screenshot(page, info, `${device}-core-ruling`);

        await goToChoicesPage(page, phone);
        await checkPanes(page, phone);

        const seen = await playToEnd(page, {
            phone,
            async onActBreak(progress) {
                if (progress.actBreaks > 1) return;
                await expect(page.locator(`${ROOT} .bk-act-title`)).toHaveText(/^End of Act \d$/);
                await expect(page.locator(`${ROOT} .bk-advance-go`)).toBeDisabled();
                await page.locator(`${ROOT} .bk-act-break`).scrollIntoViewIfNeeded();
                await screenshot(page, info, `${device}-core-act-break`);
            },
        });
        expect(seen.actBreaks, 'an act break comes before the ending').toBeGreaterThan(0);

        const ending = page.locator(`${ROOT} .bk-ending`);
        await expect(ending).toBeVisible({ timeout: 30000 });
        await expect(ending.locator('.bk-finished')).toHaveText('This story is finished. You can read it, and you can start a new one.');
        await expect(ending.locator('.bk-verification')).toHaveText('Verified');
        // Play again starts a separate copy; the finished story stays sealed.
        await expect(ending.locator('.bk-ending-actions button')).toHaveText(['Open the Chronicle', 'Play again']);
        expect(Math.min(...await ending.locator('.bk-ending-actions button').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().height))))).toBeGreaterThanOrEqual(44);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-core-ending`);

        await press(page, ending.locator('.bk-open-chronicle'), phone);
        const chronicle = page.locator(`${ROOT} .bk-chronicle`);
        await expect(chronicle).toBeVisible();
        await expect(chronicle.locator('.bk-book-jump')).toBeVisible();
        await expect(chronicle.locator('.bk-export')).toHaveAttribute('href', /format=json/);
        // Jump to Act 1 and the Ending to verify chapter headings and verification badge in the paginated book.
        await chronicle.locator('.bk-book-jump').selectOption({ label: 'Act 1' });
        await expect(chronicle.locator('.bk-page[data-bk-active=\'true\'] .bk-chapter-title')).toHaveText('Act 1');
        await chronicle.locator('.bk-book-jump').selectOption({ label: 'Ending & Colophon' });
        await expect(chronicle.locator('.bk-page[data-bk-active=\'true\'] .bk-verification')).toHaveText('Verified');
        await screenshot(page, info, `${device}-core-chronicle`);

        // The finished campaign cannot be played on.
        const archive = await (await account.context.request.get('/api/boxes-and-kitties/archive', { headers: account.headers })).json();
        const id = archive.items[0].id;
        const refused = await account.context.request.post(`/api/boxes-and-kitties/campaigns/${id}/choose`, {
            headers: account.headers, data: { seq: 1, choiceId: 'a' },
        });
        expect(refused.status()).toBe(409);
        expect((await refused.json()).error).toBe('campaign_sealed');
        await press(page, chronicle.locator('.bk-back'), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-cards .bk-card`)).toHaveCount(0);
        await expect(page.locator(`${ROOT} .bk-spine[data-chronicle-id='${id}']`)).toHaveCount(1);

        await page.goto(`/boxes-and-kitties?campaign=${id}`);
        await expect(page.locator(`${ROOT} .bk-ending`)).toBeVisible({ timeout: 60000 });
        await expect(page.locator(`${ROOT} .bk-table-view, ${ROOT} .bk-plaque`)).toHaveCount(0);
        expect((await tableState(page)).view).toBe('ending');
    });
}
