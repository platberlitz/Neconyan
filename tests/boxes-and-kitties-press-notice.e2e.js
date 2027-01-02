/* global document, innerHeight, innerWidth */
import path from 'node:path';
import { expect } from '@playwright/test';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, contrastProblems, goToChoice, goToChoicesPage, layoutProblems, openAccount, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { player } from './boxes-and-kitties-kamige-reader.js';
import { open } from './boxes-and-kitties-kamige-tellings.js';

// A press at the table that never arrived says so where the player is looking, in every layout.

const FAILED = `${ROOT} .bk-table-notice .bk-press-failed`;
const WORDS = 'That did not go through. Try again.';
const LAYOUTS = ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'casebook-column', 'storybook-folio', 'tactical-minimal', 'cinema-dock'];

/** Whether the whole message is on the screen with nothing over it, and lies over none of the buttons in `controls`. Resolves to '' when all is well. */
const noticeProblem = (page, controls) => page.evaluate(selector => {
    const node = document.querySelector('#bk-root .bk-press-failed');
    const box = node.getBoundingClientRect();
    if (!box.width || box.top < 0 || box.left < 0 || box.bottom > innerHeight + 0.5 || box.right > innerWidth) return `off the screen: ${JSON.stringify(box)}`;
    for (const y of [box.top + 4, box.bottom - 4]) {
        const top = document.elementFromPoint(box.left + box.width / 2, y);
        if (!node.contains(top)) return `covered by ${top?.className}`;
    }
    for (const other of document.querySelectorAll(selector)) {
        const { top, bottom, left, right, width } = other.getBoundingClientRect();
        const page = other.closest('.bk-page')?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
        if (width && Math.max(top, page.top) < box.bottom - 1 && Math.min(bottom, page.bottom) > box.top + 1 && left < box.right && right > box.left) return `lies over ${other.textContent}`;
    }
    return '';
}, controls);

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`a press that is lost on the way says so, and goes through the next time, on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone });
        await openKamige(page);
        await beginStory(page, 'Kneading You', phone);
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const overview = await (await page.request.get(new URL('/api/boxes-and-kitties/overview?kind=kamige', page.url()).href)).json();
        const { id } = overview.active[0];
        const run = open(root, id);
        playKamige(run, player(run.world, {}), { solve: true, tell: false, until: state => state.phase === 'awaiting-advance' });
        await page.goto(new URL(`/?neconyanView=kamige-maker&campaign=${id}`, page.url()).href);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await settled(page);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        await press(page, page.locator(`${ROOT} .bk-offer`).first(), phone);
        for (const notice of await page.locator(`${ROOT} .bk-table-notice`).all()) await expect(notice).toBeHidden();

        const lost = url => /\/(advance|choose)$/.test(url.pathname);
        await page.route(lost, route => route.abort('connectionfailed'));
        const failed = page.waitForEvent('requestfailed', request => request.url().endsWith('/advance'));
        await press(page, page.locator(`${ROOT} .bk-advance-go`), phone);
        await failed;
        // The same press is sent again a few times before it counts as lost.
        await expect(page.locator(`${ROOT} .bk-table-view > .bk-announce`)).toHaveText(WORDS, { timeout: 20000 });
        await expect(page.locator(`${ROOT} .bk-advance-go`)).toBeEnabled();
        await screenshot(page, info, `press-lost-act-break-${size}`);
        await expect(page.locator(FAILED)).toHaveText(WORDS);
        expect(await noticeProblem(page, '#bk-root .bk-advance-go')).toBe('');
        await expect(page.locator(`${ROOT} .bk-advance-go`), 'what was pressed stays in sight').toBeInViewport({ ratio: 0.9 });
        expect(await layoutProblems(page)).toEqual([]);
        expect(await contrastProblems(page, { text: ['.bk-storyteller-notice-text'] })).toEqual([]);

        await page.unroute(lost);
        await press(page, page.locator(`${ROOT} .bk-advance-go`), phone);
        await expect(page.locator(`${ROOT} .bk-act-break`)).toHaveCount(0, { timeout: 30000 });
        await expect(page.locator(FAILED)).toHaveCount(0);

        // The same in the story, in every layout.
        await settled(page);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        await page.route(lost, route => route.abort('connectionfailed'));
        const card = page.locator(`${ROOT} .bk-page--choices :is(.bk-plaque, .bk-talk-chip):not([disabled])`).first();
        await goToChoice(page, card, phone);
        await press(page, card, phone);
        await expect(page.locator(FAILED)).toHaveText(WORDS, { timeout: 20000 });
        await screenshot(page, info, `press-lost-story-${size}`);
        await page.unroute(lost);

        // A refusal, in every layout: the message is in sight, and so is what was pressed.
        await page.route(lost, route => route.fulfill({ status: 409, json: { error: 'not_now', message: 'That is not possible right now.' } }));
        const worn = await page.locator(ROOT).getAttribute('data-bk-layout');
        const problems = [];
        for (const layout of LAYOUTS) {
            await page.locator(ROOT).evaluate((node, value) => {
                node.querySelector('.bk-press-failed')?.remove();
                node.dataset.bkLayout = value;
            }, layout);
            const plaque = page.locator(`${ROOT} .bk-page--choices .bk-plaque:not([disabled])`).last();
            await goToChoice(page, plaque, phone);
            await press(page, plaque, phone);
            await expect(page.locator(FAILED)).toHaveText('That is not possible right now.');
            await expect(card).toBeEnabled();
            await expect(plaque).toBeEnabled();
            const problem = await noticeProblem(page, '#bk-root .bk-page--choices button');
            if (problem) problems.push(`${layout}: ${problem}`);
            if (!await plaque.evaluate(node => {
                const [box, view] = [node.getBoundingClientRect(), node.closest('.bk-page').getBoundingClientRect()];
                return box.top < Math.min(view.bottom, innerHeight) - 20 && box.bottom > Math.max(view.top, 0) + 20;
            })) problems.push(`${layout}: what was pressed has left the screen`);
            await screenshot(page, info, `press-refused-${layout}-${size}`);
        }
        await page.locator(ROOT).evaluate((node, value) => { node.dataset.bkLayout = value; }, worn);
        expect(problems).toEqual([]);
    });
}
