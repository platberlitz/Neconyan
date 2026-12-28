/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, contrastProblems, goToChoice, layoutProblems, openAccount, press, screenshot, settle, useStyle } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, faceAndWords, follow, openKamige, phase, playOne, scrollsOn } from './boxes-and-kitties-kamige-e2e-helpers.js';

// The Bonds page (milestone V5): a bond moves in the story, says why, and the page keeps it.

test.describe.configure({ mode: 'serial' });

const BONDS = `${ROOT} .bk-bonds`;

/** Words cut off, controls too small, or anything wider than the page. Resolves to '' when all is well. */
const pageProblems = page => page.evaluate(() => {
    const host = document.querySelector('#bk-root .bk-bonds');
    if (document.documentElement.scrollWidth > window.innerWidth) return 'the page scrolls sideways';
    for (const node of host.querySelectorAll('button, .bk-bonds-exact')) {
        const box = node.getBoundingClientRect();
        if (box.width && box.height < 44) return `${node.textContent} is ${box.height} px high`;
    }
    for (const node of host.querySelectorAll('.bk-meter-name, .bk-meter-level, .bk-bond-stage, h3, dd > span')) {
        if (node.getClientRects().length && node.scrollWidth > node.clientWidth + 1 && window.getComputedStyle(node).display !== 'inline') return `${node.textContent} is cut`;
    }
    return '';
});

const LABELS = ['.bk-meter-name', '.bk-meter-level', '.bk-bond-pick', '.bk-bond-name', '.bk-bond-stage', '.bk-bond-drift', '.bk-bond-fact dt', '.bk-bond-fact dd', '.bk-bond-tag', '.bk-bonds-exact', '.bk-bonds-switch-btn'];

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`a bond moves in the story and the Bonds page keeps it on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        await openKamige(page);
        await beginStory(page, 'Kneading You', phone);
        // Everything a waiting card or a progress line says once the story is open.
        await page.evaluate(() => {
            window.bkWaiting = new Set();
            new window.MutationObserver(() => document.querySelectorAll('#bk-root :is(.bk-working-label, .bk-working:not(:has(*)))')
                .forEach(node => window.bkWaiting.add(node.textContent.trim())))
                .observe(document.body, { childList: true, subtree: true, characterData: true });
        });
        const open = id => press(page, page.locator(phone ? `${ROOT} .bk-tab[data-bk-tab="${id}"]` : `${ROOT} .bk-bonds-switch-btn[data-bk-opens="${id}"]`), phone);
        const opener = page.locator(phone ? `${ROOT} .bk-tab[data-bk-tab="bonds"]` : `${ROOT} .bk-bonds-switch-btn[data-bk-opens="bonds"]`);

        if (phone) {
            // What can end the story early stands beside it, not only on the Sheet tab.
            const strip = page.locator(`${ROOT} .bk-strip`);
            await expect(strip).toHaveText(/Health \d+ of \d+\s*Resolve \d+ of \d+\s*Doom/);
            for (const words of await strip.locator('.bk-strip-vitals, .bk-strip-clock').all()) await expect(words).toBeInViewport({ ratio: 1 });
            expect((await strip.boundingBox()).height, 'one line').toBeLessThan(40);
            await screenshot(page, info, 'kamige-meters-phone');
        }
        await open('bonds');
        await expect(page.locator(BONDS)).toBeVisible();
        await expect(page.locator(`${BONDS} .bk-bond-card:visible .bk-bond-stage`).first()).toHaveText('Stranger');
        await expect(page.locator(`${BONDS} .bk-bond-card:visible`)).toHaveCount(phone ? 1 : 3);
        await screenshot(page, info, `bonds-start-${size}`);
        expect(await pageProblems(page)).toBe('');
        await open('story');
        await expect(page.locator(BONDS)).toBeHidden();

        const why = page.locator(`${ROOT} .bk-bond-why`);
        const card = page.locator(`${ROOT} .bk-stagecard`);
        for (let turn = 0; turn < 30 && !await why.isVisible() && await phase(page) !== 'awaiting-advance'; turn++) {
            await follow(page, () => playOne(page, phone, turn));
        }
        await expect(why).toContainText(/(Heart|Trust) [+−]\d/);
        const dot = await opener.locator('.bk-room-dot').boundingBox();
        expect(Math.abs(dot.width - dot.height), 'the dot is round').toBeLessThan(1);
        await screenshot(page, info, `bonds-moved-${size}`);
        for (let turn = 0; turn < 30 && !await card.count() && await phase(page) !== 'awaiting-advance'; turn++) {
            await follow(page, () => playOne(page, phone, turn));
            await page.waitForTimeout(300);
        }
        await expect(card).toContainText('Stranger, now Noticed');
        await screenshot(page, info, `bonds-stage-card-${size}`);
        const activePage = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
        if (phone) {
            const [sheet, words] = await Promise.all([card.boundingBox(), activePage.boundingBox()]);
            expect(sheet.y + sheet.height, 'the card leaves the words readable').toBeLessThanOrEqual(words.y);
            await goToChoice(page, page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-page-index] .bk-bubble-head`).first(), phone);
            await expect(card).toBeVisible();
        }
        const [low, tag] = await Promise.all([card.boundingBox(), activePage.locator('.bk-bubble-head').first().boundingBox()]);
        expect(low.y + low.height, 'the card leaves the speaker\'s name whole').toBeLessThanOrEqual(tag.y);
        if (!phone) {
            const { face, over } = await faceAndWords(page);
            info.annotations.push({ type: 'face', description: JSON.stringify([face, low]) });
            expect(over, 'the stage card leaves the face clear').toEqual([]);
            const sheet = await page.locator(`${ROOT} .bk-right-inner`).boundingBox();
            expect(sheet.y, 'the sheet starts below the card, so no row is cut').toBeGreaterThanOrEqual(low.y + low.height);
            const edge = await page.locator(`${ROOT} .bk-right`).boundingBox();
            expect(low.y, 'the card stands inside the sheet\'s column').toBeGreaterThan(edge.y);
        }
        const waiting = await page.evaluate(() => [...window.bkWaiting]);
        expect(waiting).toContain('The next page is on its way');
        expect(waiting.filter(text => /writing|setting the scene|weighing/i.test(text)), 'no model is asked in a written story').toEqual([]);
        const table = () => page.locator(`${ROOT} .bk-folio`).evaluate(node => Math.round(node.getBoundingClientRect().height));
        const withCard = await table();
        await closeStageCard(page, phone);
        expect(await table(), 'the table keeps its size under the card').toBe(withCard);

        await expect(opener).toHaveAttribute('data-bk-unread', 'true');
        await open('bonds');
        await expect(opener).toHaveAttribute('data-bk-unread', 'false');
        await expect(page.locator(`${BONDS} .bk-bond-stage`, { hasText: 'Noticed' })).toHaveCount(1);
        await expect(page.locator(`${BONDS} .bk-meter-level`).first()).not.toHaveText(/\d/);
        await screenshot(page, info, `bonds-page-${size}`);
        expect(await pageProblems(page)).toBe('');
        expect(await layoutProblems(page)).toEqual([]);

        const more = page.locator(`${BONDS} .bk-more-below`);
        const goesOn = () => page.locator(`${ROOT} .bk-folio`).evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop > 4);
        if (!phone) expect(await goesOn(), 'three people reach past a desktop table').toBe(true);
        for (let step = 0; step < 6 && await goesOn(); step++) {
            await expect(more).toBeVisible();
            await scrollsOn(page, `${ROOT} .bk-folio`, more, phone);
        }
        await expect(more).toBeHidden();
        await expect(page.locator(`${BONDS} .bk-bonds-exact`)).toBeInViewport({ ratio: 1 });
        await screenshot(page, info, `bonds-page-end-${size}`);

        const row = page.locator(`${BONDS} .bk-bonds-exact`);
        expect((await row.boundingBox()).height, 'the whole row can be pressed').toBeGreaterThanOrEqual(44);
        // What a finger can really press around the drawn box, point by point.
        const reach = await row.evaluate(node => {
            const box = node.querySelector('input').getBoundingClientRect();
            const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
            const mine = (px, py) => document.elementFromPoint(px, py)?.closest('.bk-bonds-exact') === node;
            const run = (dx, dy) => { let n = 0; while (n < 400 && mine(x + dx * (n + 1), y + dy * (n + 1))) n++; return n; };
            return { width: run(-1, 0) + run(1, 0) + 1, height: run(0, -1) + run(0, 1) + 1 };
        });
        info.annotations.push({ type: 'exact numbers', description: JSON.stringify(reach) });
        expect(Math.min(reach.width, reach.height), JSON.stringify(reach)).toBeGreaterThanOrEqual(44);
        await press(page, row.locator('span'), phone);
        await expect(page.locator(`${BONDS} .bk-meter-level`).first()).toHaveText(/\d/);
        await screenshot(page, info, `bonds-exact-${size}`);
        const ends = await page.locator(`${BONDS} .bk-bond-card:visible`).first().locator('.bk-meter-track').evaluateAll(tracks => tracks.map(track => Math.round(track.getBoundingClientRect().right)));
        expect(new Set(ends).size, 'every track ends at the same place').toBe(1);

        // Two Shell Styles that repaint buttons and surfaces, beside the default.
        for (const style of ['windows-aero', 'windows-98', 'calico']) {
            await useStyle(page, style);
            await settle(page);
            expect(await contrastProblems(page, { text: LABELS }), style).toEqual([]);
        }
    });
}
