/* global document, localStorage, window, requestAnimationFrame */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, assertArtBadgeUnclipped, assertArtBadgeUnclippedAtLargeText, goToChoicesPage, goToSetupStep, layoutProblems, measureArtBadgeTopbar, openAccount, openMode, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { atRest, closeStageCard, follow, openKamige, phase, playOne, scrollCue, scrollsOn, settled, setupCue, wholeInPage } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Kamige Maker (milestone V3): the sixth mode opens its own Hall, and chapter one of both bundled
// stories reads from the first page to the chapter break with no model connected.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;
const STORIES = [
    { id: 'kneading-you', title: 'Kneading You', genre: 'Romance', tier: 'Housecat' },
    { id: 'twelve-for-supper', title: 'Twelve for Supper', genre: 'Gothic Horror', tier: 'Alley Cat' },
];

/** The open page's line, and how much of it is still unread. */
const reading = page => page.evaluate(() => ({
    length: document.querySelector('#bk-root .bk-story-pager [data-bk-active="true"] .bk-bubble-text')?.textContent.length ?? 0,
    unread: [...window.CSS.highlights.get('bk-unread') ?? []].reduce((sum, range) => sum + range.toString().length, 0),
    page: [...document.querySelectorAll('#bk-root .bk-story-pager .bk-page')].findIndex(node => node.dataset.bkActive === 'true'),
}));

/** Presses Speed and Auto as a reader would, and leaves both as they were. */
async function useReaderRow(page, phone) {
    const [, auto, speed] = await page.locator(`${ROOT} .bk-reader button`).all();
    await press(page, page.locator(`${ROOT} .bk-pager-next`), phone);
    await expect.poll(async () => (await reading(page)).unread).toBeGreaterThan(0);
    await expect(speed).toHaveAttribute('aria-label', 'Speed: Normal');
    await press(page, speed, phone);
    await expect(speed).toHaveAttribute('aria-label', 'Speed: Fast');
    await press(page, speed, phone);
    await expect(speed).toHaveAttribute('aria-label', 'Speed: Instant');
    const whole = await reading(page);
    expect(whole.length).toBeGreaterThan(0);
    expect(whole.unread).toBe(0);

    await press(page, auto, phone);
    await expect(auto).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await reading(page)).page, { timeout: 20000 }).toBe(whole.page + 1);
    await press(page, auto, phone);
    await expect(auto).toHaveAttribute('aria-pressed', 'false');
    for (const name of ['Slow', 'Normal']) {
        await press(page, speed, phone);
        await expect(speed).toHaveAttribute('aria-label', `Speed: ${name}`);
    }
}

/** What a reader cannot see whole of `selector` without scrolling the open page. */
const cutOff = (page, selector) => page.evaluate(wanted => {
    const open = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]').getBoundingClientRect();
    return [...document.querySelectorAll(`#bk-root .bk-story-pager .bk-page[data-bk-active="true"] ${wanted}`)]
        .filter(node => node.getBoundingClientRect().bottom > open.bottom + 1 || node.getBoundingClientRect().top < open.top - 1)
        .map(node => node.textContent);
}, selector);

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`the two Halls each keep their own name and games on ${size}`, async ({ app }, info) => {
        const { page } = await openAccount(app, { phone });
        expect(await openKamige(page)).toEqual(['Kamige™ Maker']);
        await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', 'kamige-maker');
        const bar = page.locator('#sb-topbar-title');
        const button = page.locator('button[data-neconyan-chat-mode="kamige-maker"]').first();
        await expect(bar).toContainText('Kamige™ Maker');
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator(`${ROOT} .bk-new-game`)).toContainText('New kamige');
        // No button stands on the title or on the words under it.
        expect(await page.locator(`${ROOT} .bk-hall-head`).evaluate(head => {
            const boxes = nodes => [...nodes].map(node => {
                const range = document.createRange();
                range.selectNodeContents(node);
                return (node.matches('button') ? node : range).getBoundingClientRect();
            });
            const words = boxes(head.querySelectorAll('.bk-hall-titles > *'));
            return boxes(head.querySelectorAll('.bk-hall-actions button')).filter(a => words.some(b => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)).length;
        })).toBe(0);
        await screenshot(page, info, `kamige-hall-${size}`);
        await openMode(page);
        await expect(page.locator(`${ROOT} h1`)).toHaveText('Boxes & Kitties');
        await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', 'boxes-and-kitties');
        await expect(bar).not.toContainText('Kamige');
        await expect(button).toHaveAttribute('aria-pressed', 'false');
        await expect(page.locator(`${ROOT} .bk-new-game`)).toContainText('New game');
    });

    test(`art progress stays visible in the Kamige topbar on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        let pending = 0;
        const { page } = await openAccount(app, { phone });
        // The mock only changes campaign snapshots, so read them through polling instead of the live stream.
        await page.evaluate(() => { window.EventSource = undefined; });
        await page.route(url => /\/api\/boxes-and-kitties\/campaigns\/[^/]+$/.test(url.pathname), async route => {
            if (route.request().method() !== 'GET') return route.continue();
            const response = await route.fetch();
            const body = await response.json();
            body.artJobs = { ...(body.artJobs || {}), pendingCount: pending };
            await route.fulfill({ response, json: body });
        });
        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        const card = page.locator(`${GALLERY} button`).filter({ hasText: 'Kneading You' }).first();
        await press(page, card, phone);
        await expect.poll(() => setupCue(page)).toBe('');
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        const badge = page.locator(`${ROOT} .bk-topbar [data-bk-art-progress]`);
        await expect(badge).toBeHidden({ timeout: 8000 });
        const idleNormal = await measureArtBadgeTopbar(page);
        pending = 2;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(badge).toBeVisible({ timeout: 8000 });
        await expect(badge).toHaveText('Drawing art (2)');
        const fit = await assertArtBadgeUnclipped(page, 'Drawing art (2)');
        expect(fit.badgeWidth).toBeGreaterThan(24);
        if (phone) {
            expect(fit.wrapped, JSON.stringify(fit)).toBe(true);
            expect(fit.ownRow, JSON.stringify(fit)).toBe(true);
            expect(await measureArtBadgeTopbar(page), 'active badge keeps the phone topbar layout').toEqual(idleNormal);
        } else {
            expect(fit.wrapped, JSON.stringify(fit)).toBe(false);
        }
        await screenshot(page, info, `kamige-art-progress-${size}`);
        pending = 3;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(badge).toHaveText('Drawing art (3)', { timeout: 8000 });
        pending = 0;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await expect(badge).toBeHidden({ timeout: 8000 });
        expect(await measureArtBadgeTopbar(page), 'cleared badge restores the topbar').toEqual(idleNormal);
        await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
        try {
            const idleLarge = await measureArtBadgeTopbar(page);
            pending = 2;
            await page.evaluate(() => window.dispatchEvent(new Event('online')));
            await expect(badge).toHaveText('Drawing art (2)', { timeout: 8000 });
            const large = await assertArtBadgeUnclippedAtLargeText(page, 'Drawing art (2)', { expectWrapped: phone, expectOwnRow: phone, keepFont: true });
            expect(parseFloat(large.fontSize)).toBeGreaterThan(14);
            if (phone) expect(await measureArtBadgeTopbar(page), 'large active badge keeps the phone topbar layout').toEqual(idleLarge);
            pending = 0;
            await page.evaluate(() => window.dispatchEvent(new Event('online')));
            await expect(badge).toBeHidden({ timeout: 8000 });
            expect(await measureArtBadgeTopbar(page), 'large cleared badge restores the topbar').toEqual(idleLarge);
        } finally {
            await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
        }
    });

    for (const story of STORIES) {
        test(`chapter one of ${story.title} plays on ${size} with no model`, async ({ app }, info) => {
            test.setTimeout(300000);
            // One story is read with motion and one with Reduce Motion, which shows every line at once.
            const motion = story.id === 'kneading-you';
            const { page } = await openAccount(app, { phone, contextOptions: { reducedMotion: motion ? 'no-preference' : 'reduce' } });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await openKamige(page);
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            const card = page.locator(`${GALLERY} button`).filter({ hasText: story.title }).first();
            await expect(card).toContainText(story.genre);
            await press(page, card, phone);
            await card.evaluate(node => node.scrollIntoView({ block: 'center' }));
            await expect.poll(() => setupCue(page), { message: 'setup' }).toBe('');
            await screenshot(page, info, `kamige-setup-${story.id}-${size}`);
            await goToSetupStep(page, 'character', phone);
            await page.locator('#bk-setup-name').fill('Wren Ashdown');
            await goToSetupStep(page, 'rules', phone);
            await expect(page.locator(`${ROOT} details[data-bk-setup-extra='kamige']`)).toBeVisible();
            await expect.poll(() => setupCue(page), { message: 'rules' }).toBe('');
            await screenshot(page, info, `kamige-rules-${story.id}-${size}`);
            const toggles = await page.locator(`${ROOT} .bk-setup .bk-accept:visible`).evaluateAll(rows => rows.map(row => {
                const { width, height } = row.getBoundingClientRect();
                return { name: row.textContent.trim().slice(0, 40), width: Math.round(width), height: Math.round(height * 10) / 10 };
            }));
            info.annotations.push({ type: 'setup toggles', description: JSON.stringify(toggles) });
            expect(toggles.length).toBeGreaterThan(0);
            for (const toggle of toggles) expect(toggle.height, toggle.name).toBeGreaterThanOrEqual(44);
            const setupMore = page.locator(`${ROOT} .bk-setup-pager .bk-more-below`);
            for (let n = 0; n < 12 && await setupMore.isVisible(); n++) {
                await scrollsOn(page, ROOT, setupMore, phone);
                await expect.poll(() => setupCue(page)).toBe('');
            }
            await expect(setupMore).toBeHidden();
            await goToSetupStep(page, 'terms', phone);
            await expect(page.locator(`${ROOT} .bk-setup`)).toContainText(`Difficulty: ${story.tier}`);
            await press(page, page.locator('#bk-setup-accept'), phone);
            // What stands on the first page in the first frame that shows it.
            await page.evaluate(() => {
                const look = () => {
                    const words = document.querySelector('#bk-root .bk-story-pager [data-bk-active="true"] .bk-bubble-text');
                    if (!words) return void requestAnimationFrame(look);
                    window.bkFirstPage = {
                        reader: Boolean(document.querySelector('#bk-root .bk-reader')),
                        unread: [...window.CSS.highlights.get('bk-unread') ?? []].reduce((sum, range) => sum + range.toString().length, 0),
                        length: words.textContent.length,
                    };
                };
                requestAnimationFrame(look);
            });
            await press(page, page.locator(`${ROOT} .bk-begin`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await settled(page);
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'classic-adv');
            const first = await page.evaluate(() => window.bkFirstPage);
            expect(first.reader).toBe(true);
            expect(first.unread > first.length / 2, `unread in the first frame: ${first.unread} of ${first.length}`).toBe(motion);

            const row = page.locator(`${ROOT} .bk-reader`);
            await expect(row.locator('button')).toHaveCount(3);
            for (const box of await row.locator('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))) {
                expect(box.height).toBeGreaterThanOrEqual(44);
            }
            await expect(page.locator(`${ROOT} .bk-actor-slot img:visible, ${ROOT} .bk-stage-cast span:visible`).first()).toBeVisible();
            await screenshot(page, info, `kamige-story-${story.id}-${size}`);
            await expect(page.locator(`${ROOT} .bk-reroll`)).toHaveCount(0);
            await expect(page.locator(`${ROOT} [data-bk-art-progress]`), 'nothing is being drawn').toBeHidden();
            if (motion) await useReaderRow(page, phone);

            for (let turn = 0; turn < 60 && await phase(page) !== 'awaiting-advance'; turn += 1) {
                await closeStageCard(page, phone);
                await goToChoicesPage(page, phone);
                if (turn < 4) {
                    expect(await cutOff(page, '.bk-plaque-plain'), 'every answer shows whole').toEqual([]);
                    await expect.poll(() => scrollCue(page)).toBe('');
                    await screenshot(page, info, `kamige-choices-${story.id}-${turn}-${size}`);
                    expect(await layoutProblems(page)).toEqual([]);
                }
                await follow(page, () => playOne(page, phone, turn));
                await settled(page);
            }
            expect(await phase(page)).toBe('awaiting-advance');
            await screenshot(page, info, `kamige-chapter-end-${story.id}-${size}`);

            await closeStageCard(page, phone);
            const next = page.locator(`${ROOT} .bk-pager-next`);
            for (let turned = 0; turned < 40 && await next.isEnabled(); turned += 1) await press(page, next, phone);
            const ending = page.locator(`${ROOT} .bk-act-break`);
            await expect(ending).toBeVisible();
            await expect(ending).toContainText('End of Chapter 1');
            await expect(ending.locator('.bk-party-keep, [data-advance-id="hardy"]')).toHaveCount(0);
            await expect(ending.locator('.bk-offer')).toHaveCount(2);
            await expect.poll(() => page.evaluate(() => {
                const track = document.querySelector('#bk-root .bk-pages').getBoundingClientRect();
                const panel = document.querySelector('#bk-root .bk-act-break').closest('.bk-page').getBoundingClientRect();
                return Math.abs(panel.left - track.left);
            })).toBeLessThan(2);
            await expect.poll(() => scrollCue(page)).toBe('');
            await screenshot(page, info, `kamige-chapter-break-${story.id}-${size}`);
            expect(await cutOff(page, '.bk-offer'), 'every advance shows whole').toEqual([]);
            await press(page, ending.getByRole('radio').first(), phone);
            await expect(ending.getByRole('radio', { checked: true })).toHaveCount(1);
            await expect(ending.locator('.bk-offer[aria-checked="true"] .fa-check')).toBeVisible();
            const more = page.locator(`${ROOT} .bk-more-below`);
            if (phone) {
                await expect(more).toBeHidden();
                expect(await cutOff(page, '.bk-act-banner, .bk-advance-go')).toEqual([]);
            }
            for (let pressed = 0; pressed < 6 && await more.isVisible(); pressed += 1) {
                const from = await page.locator(`${ROOT} .bk-page[data-bk-active="true"]`).evaluate(node => node.scrollTop);
                await press(page, more, phone);
                await expect.poll(() => page.locator(`${ROOT} .bk-page[data-bk-active="true"]`).evaluate(node => node.scrollTop)).toBeGreaterThan(from);
                await atRest(page, `${ROOT} .bk-page[data-bk-active="true"]`);
            }
            for (const reached of ['.bk-rest-more', '.bk-advance-go']) expect(await wholeInPage(page, reached), reached).toBeTruthy();
            await screenshot(page, info, `kamige-chapter-rest-${story.id}-${size}`);
            const room = await page.evaluate(root => {
                const row = document.querySelector(`${root} .bk-reader`).getBoundingClientRect();
                const tabs = document.querySelector(`${root} .bk-tabs`).getBoundingClientRect();
                const buttons = [...document.querySelectorAll(`${root} .bk-reader button`)].map(button => button.getBoundingClientRect());
                const seen = buttons.every(box => [box.top + 2, box.bottom - 2].every(y => document.elementFromPoint(box.left + box.width / 2, y)?.closest('.bk-reader')));
                return { inWindow: row.top >= 0 && row.bottom <= window.innerHeight, clearOfTabs: row.bottom <= tabs.top || row.top >= tabs.bottom || row.right <= tabs.left || row.left >= tabs.right, seen };
            }, ROOT);
            expect(room).toEqual({ inWindow: true, clearOfTabs: true, seen: true });

            // A link that names the other mode still ends up in the right one.
            const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview?kind=kamige')).json()).active[0].id);
            if (motion) await page.evaluate(() => localStorage.setItem('neconyan:boxes-and-kitties:perf:v1', 'lite'));
            await page.goto(new URL(`/?neconyanView=boxes-and-kitties&campaign=${id}`, page.url()).href);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#sb-topbar-title')).toContainText('Kamige™ Maker');
            await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', 'kamige-maker');
            if (motion) {
                // Lite shows whole lines too, although this reader asked for motion at Normal speed.
                await expect(page.locator(ROOT)).toHaveAttribute('data-bk-perf', 'lite');
                await expect(page.locator(`${ROOT} .bk-reader button`).last()).toHaveAttribute('aria-label', 'Speed: Normal');
                const back = page.locator(`${ROOT} .bk-pager-prev`);
                while (await back.isEnabled()) await press(page, back, phone);
                await expect.poll(async () => (await reading(page)).length).toBeGreaterThan(0);
                expect((await reading(page)).unread).toBe(0);
            }
            await goToChoicesPage(page, phone);
            await press(page, ending.getByRole('radio').first(), phone);
            const startChapter = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/advance'));
            await press(page, ending.locator('.bk-advance-go'), phone);
            const advanced = await startChapter;
            expect(advanced.ok()).toBe(true);
            const { state: chapter } = await advanced.json();
            expect(chapter.act).toBe(2);
            const chapterCard = page.locator(`${ROOT} .bk-page[data-bk-page-kind="chapter"][data-bk-active="true"]`);
            await expect(chapterCard.getByRole('heading', { name: 'Chapter 2' })).toBeVisible();
            for (const turn of chapter.turns.filter(turn => turn.act < chapter.act)) {
                await expect(page.locator(`${ROOT} .bk-pages [data-turn="${turn.n}"]`)).toHaveCount(0);
            }
            await screenshot(page, info, `kamige-chapter-start-${story.id}-${size}`);
            await goToChoicesPage(page, phone);
            await expect(page.locator(`${ROOT} .bk-page--choices[data-bk-active="true"] button:enabled`).first()).toBeVisible();
            expect(errors).toEqual([]);
        });
    }
}
