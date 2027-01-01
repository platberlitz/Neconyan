/* global document, getComputedStyle, requestAnimationFrame, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, currentTurnNumber, goToChoice, goToChoicesPage, openAccount, openMode, openStudioTab, press, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// A player on the Choices page stays there while the table finishes loading behind them: a late redraw never turns the
// page, drops a press that is being held or takes the keyboard's place away. Turning the device keeps the page too, and
// leaving Table Studio never shows the table it replaced.

const PLAQUE = `${ROOT} .bk-page--choices .bk-plaque:not([data-bk-risk='deadly'])`;
const onChoices = page => page.locator(`${ROOT} .bk-page--choices[data-bk-active='true']`).count().then(count => count ? 'true' : 'false');
const note = (...args) => { if (process.env.BK_FIT_LOG) console.log(...args); };

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`the Choices page holds still while the table finishes loading on ${device}`, async ({ app }) => {
        test.setTimeout(420000);
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await beginCampaign(page, { phone });
        const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);

        // Opens the table with one of its pieces still on the way, as on a slow connection; the answer brings it in.
        const openEarly = async file => {
            let release;
            let asked = false;
            const gate = new Promise(resolve => { release = resolve; });
            await page.route(file, async route => {
                asked = true;
                const response = await route.fetch();
                await gate;
                await route.fulfill({ response });
            });
            await page.goto(`/boxes-and-kitties?campaign=${id}`, { timeout: 60000 });
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
            await waitForChoices(page);
            await goToChoicesPage(page, phone);
            // Everything else has arrived, so the next redraw is this piece's own.
            await page.waitForTimeout(2500);
            if (!asked) {
                await page.unroute(file);
                return null;
            }
            return async () => {
                const arrived = page.waitForResponse(response => file.test(response.url()));
                release();
                await arrived;
                await page.waitForTimeout(1000);
                await settle(page);
                await page.unroute(file);
            };
        };

        // A person to talk to, so the table also fetches its talk row.
        await page.route(new RegExp(`/api/boxes-and-kitties/campaigns/${id}$`), async route => {
            const response = await route.fetch();
            const view = await response.json();
            if (view.state?.choices) view.state.choices.talks = [{ id: 'talk-tam', label: 'Talk to Tam Wren', talk: { npc: 'tam', name: 'Tam Wren' } }];
            await route.fulfill({ response, json: view });
        });

        for (const [name, file] of [['roll card', /components\/roll-card\.js/], ['composer', /components\/action-composer\.js/], ['talk row', /views\/table-talk\.js/]]) {
            // Left alone, with the keyboard on a choice: the page and the keyboard keep their place.
            let arrive = await openEarly(file);
            // A phone fetches the composer only once it is used, so nothing arrives late there.
            if (!arrive) {
                note(device, `late ${name}: not fetched`);
                expect(phone && name === 'composer').toBe(true);
                continue;
            }
            const plaque = page.locator(PLAQUE).first();
            await goToChoice(page, plaque, phone);
            await plaque.focus();
            await arrive();
            const focused = await page.evaluate(() => Boolean(document.activeElement?.closest('.bk-plaque')));
            note(device, `late ${name}: choices active =`, await onChoices(page), 'focus kept =', focused);
            expect.soft(await onChoices(page), `the page after a late ${name}`).toBe('true');
            expect.soft(focused, `keyboard focus after a late ${name}`).toBe(true);

            // A press held down while it arrives still counts.
            arrive = await openEarly(file);
            const before = await currentTurnNumber(page);
            const held = page.locator(PLAQUE).first();
            await goToChoice(page, held, phone);
            const box = await held.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 24));
            await page.mouse.down();
            await arrive();
            await page.mouse.up();
            await page.waitForTimeout(3000);
            await waitForChoices(page);
            const after = await currentTurnNumber(page);
            note(device, `late ${name}: held press counted =`, after > before);
            expect.soft(after, `a press held through a late ${name}`).toBeGreaterThan(before);
        }

        // Turning the device pages the text afresh but keeps the player on Choices.
        await goToChoicesPage(page, phone);
        for (const size of phone ? [{ width: 852, height: 393 }, { width: 393, height: 852 }] : [{ width: 700, height: 900 }, { width: 1280, height: 900 }]) {
            await page.setViewportSize(size);
            await page.waitForTimeout(400);
            await settle(page);
            note(device, `turned to ${size.width}: choices active =`, await onChoices(page), 'device =', await page.locator(ROOT).getAttribute('data-bk-device'));
            expect.soft(await onChoices(page), `the page at ${size.width}px`).toBe('true');
            if (await onChoices(page) !== 'true') await goToChoicesPage(page, phone);
        }

        // Leaving Table Studio: Studio, then the loading boxes, then the new table. Never the old one.
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu-item`, { hasText: 'Table Studio' }), phone);
        await openStudioTab(page, 'stage-type', phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveCount(0);
        await page.evaluate(() => {
            window.bkSeen = [];
            let from = 0;
            document.querySelector('#bk-root .bk-studio-back').addEventListener('click', () => { from = performance.now(); }, true);
            const look = () => {
                const root = document.querySelector('#bk-root');
                const plaque = root.querySelector('.bk-plaque');
                const state = root.querySelector('.bk-studio-back') ? 'studio' : root.querySelector('.bk-skeleton') ? 'loading' : root.querySelector('.bk-table-view') ? 'table' : 'other';
                const last = window.bkSeen.at(-1);
                if (from && last?.state !== state) window.bkSeen.push({ state, at: Math.round(performance.now() - from), plaques: Boolean(plaque && getComputedStyle(plaque).visibility !== 'hidden') });
                if (state !== 'table' || !from) requestAnimationFrame(look);
            };
            look();
        });
        await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await expect.poll(() => page.evaluate(() => window.bkSeen.at(-1)?.state)).toBe('table');
        const seen = await page.evaluate(() => window.bkSeen);
        note(device, 'after Back:', JSON.stringify(seen));
        const early = seen.slice(0, -1);
        expect.soft(early.filter(item => item.state === 'table' || item.plaques), 'nothing to press before the new table').toEqual([]);
        await goToChoicesPage(page, phone);
        await page.waitForTimeout(1500);
        note(device, '1.5 s after opening Choices: active =', await onChoices(page));
        expect.soft(await onChoices(page), 'the page after Table Studio').toBe('true');
    });
}

for (const device of ['phone', 'desktop']) {
    const phone = device === 'phone';

    test(`a press counts when something is written in the background on ${device}`, async ({ app }) => {
        test.setTimeout(240000);
        const { account, page } = await openAccount(app, { phone });
        await openMode(page);
        await beginCampaign(page, { phone });
        const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
        const url = `/api/boxes-and-kitties/campaigns/${id}`;
        const get = async () => (await account.context.request.get(url, { headers: account.headers })).json();
        // Another device changes a table setting: the campaign moves on by an entry while its choices stay as they are.
        let mode = 'off';
        const writeBehind = async () => {
            const { state } = await get();
            mode = mode === 'off' ? 'brief' : 'off';
            const answer = await account.context.request.put(`${url}/table`, { headers: account.headers, data: { seq: state.seq, personaMode: mode } });
            expect(answer.status(), await answer.text()).toBeLessThan(300);
            const { state: next } = await get();
            expect(next.seq).toBeGreaterThan(state.seq);
            expect(next.choices.offered).toEqual(state.choices.offered);
            return next.seq;
        };

        // The change reaches the table while a press is held and the keyboard is on that choice.
        await goToChoicesPage(page, phone);
        let before = await currentTurnNumber(page);
        const plaque = page.locator(PLAQUE).first();
        await goToChoice(page, plaque, phone);
        const box = await plaque.boundingBox();
        await plaque.focus();
        await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 24));
        await page.mouse.down();
        await writeBehind();
        await page.waitForTimeout(3000);
        await page.mouse.up();
        await page.waitForTimeout(3000);
        await waitForChoices(page);
        let after = await currentTurnNumber(page);
        note(device, 'background change under a held press: counted =', after > before);
        expect.soft(after, 'a press held through a background change').toBeGreaterThan(before);

        // The change is written but has not reached the table, so the server refuses the press as out of date.
        await goToChoicesPage(page, phone);
        before = await currentTurnNumber(page);
        const answers = [];
        page.on('response', response => { if (response.url().endsWith('/choose')) answers.push(response.status()); });
        await page.route(/\/choose$/, async route => {
            await page.unroute(/\/choose$/);
            await writeBehind();
            await route.continue();
        });
        const again = page.locator(PLAQUE).first();
        await goToChoice(page, again, phone);
        await press(page, again, phone);
        await page.waitForTimeout(5000);
        await waitForChoices(page);
        after = await currentTurnNumber(page);
        note(device, 'refused as out of date: answers =', JSON.stringify(answers), 'counted =', after > before);
        expect(answers[0]).toBe(409);
        expect.soft(after, 'a press refused as out of date').toBeGreaterThan(before);
        expect.soft(after, 'the press counts once').toBeLessThanOrEqual(before + 1);
    });
}
