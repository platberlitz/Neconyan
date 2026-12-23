/* global document, window, requestAnimationFrame */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';

// Kamige Maker (milestone V3): the sixth mode opens its own Hall, and chapter one of both bundled
// stories reads from the first page to the chapter break with no model connected.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;
const STORIES = [
    { id: 'kneading-you', title: 'Kneading You', genre: 'Romance', tier: 'Housecat' },
    { id: 'twelve-for-supper', title: 'Twelve for Supper', genre: 'Gothic Horror', tier: 'Alley Cat' },
];

/** Opens the kamige Hall and returns every heading painted on the way. */
async function openKamige(page) {
    await page.evaluate(() => {
        const seen = window.bkHeadings = [];
        const look = () => {
            const words = document.querySelector('#bk-root h1')?.textContent;
            if (words && seen.at(-1) !== words) seen.push(words);
            requestAnimationFrame(look);
        };
        look();
    });
    await page.evaluate(() => window.NeconyanShell.activateMode('kamige-maker'));
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
    return page.evaluate(() => window.bkHeadings);
}

const phase = page => page.locator(`${ROOT} .bk-table-view`).getAttribute('data-bk-phase');

async function settled(page) {
    await expect.poll(() => phase(page), { timeout: 30000 }).toMatch(/^awaiting-/);
}

/** Presses what the scene still needs: a line, an answer, a person, then Move on. */
async function playOne(page, phone, turn) {
    await goToChoicesPage(page, phone);
    const open = selector => page.locator(`${ROOT} .bk-page--choices ${selector}`);
    const line = open('.bk-talk-lines .bk-plaque:not([disabled])');
    if (await line.count()) return press(page, line.first(), phone);
    const leave = open('.bk-talk-leave:not([disabled])');
    if (await leave.count()) return press(page, leave.first(), phone);
    const answer = open('.bk-plaque-plain[data-bk-kind="decision"]:not([disabled])');
    if (await answer.count()) return press(page, answer.first(), phone);
    const people = open('.bk-talk-chip:not([disabled])');
    const count = await people.count();
    if (count) return press(page, people.nth(turn % count), phone);
    return press(page, open('.bk-plaque-plain[data-bk-kind="scene-on"]:not([disabled])').first(), phone);
}

/** Makes one press and waits until the turn the server answered with is on the page. */
async function follow(page, act) {
    const choices = page.locator(`${ROOT} .bk-page--choices`);
    const before = await choices.innerHTML();
    const [response] = await Promise.all([
        page.waitForResponse(answer => answer.request().method() === 'POST' && /\/choose$/.test(new URL(answer.url()).pathname), { timeout: 30000 }),
        act(),
    ]);
    const { state } = await response.json();
    await expect.poll(async () => {
        if (await phase(page) === 'awaiting-advance') return true;
        if (state.phase === 'narrating') {
            return new RegExp(`Turn ${state.turn + 1}\\b`).test(await page.locator(`${ROOT} .bk-topbar-meta`).first().textContent());
        }
        return await choices.innerHTML().catch(() => before) !== before && await choices.locator('button:not([disabled])').count() > 0;
    }, { timeout: 30000, message: 'the next turn is drawn' }).toBe(true);
}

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
        await screenshot(page, info, `kamige-hall-${size}`);
        await openMode(page);
        await expect(page.locator(`${ROOT} h1`)).toHaveText('Boxes & Kitties');
        await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', 'boxes-and-kitties');
        await expect(bar).not.toContainText('Kamige');
        await expect(button).toHaveAttribute('aria-pressed', 'false');
        await expect(page.locator(`${ROOT} .bk-new-game`)).toContainText('New game');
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
            await screenshot(page, info, `kamige-setup-${story.id}-${size}`);
            await goToSetupStep(page, 'character', phone);
            await page.locator('#bk-setup-name').fill('Wren Ashdown');
            await goToSetupStep(page, 'rules', phone);
            await expect(page.locator(`${ROOT} details[data-bk-setup-extra='kamige']`)).toBeVisible();
            await screenshot(page, info, `kamige-rules-${story.id}-${size}`);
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
            await screenshot(page, info, `kamige-story-${story.id}-${size}`);
            await expect(page.locator(`${ROOT} .bk-reroll`)).toHaveCount(0);

            for (let turn = 0; turn < 60 && await phase(page) !== 'awaiting-advance'; turn += 1) {
                await goToChoicesPage(page, phone);
                if (turn < 4) {
                    await screenshot(page, info, `kamige-choices-${story.id}-${turn}-${size}`);
                    expect(await layoutProblems(page)).toEqual([]);
                }
                await follow(page, () => playOne(page, phone, turn));
                await settled(page);
            }
            expect(await phase(page)).toBe('awaiting-advance');
            await screenshot(page, info, `kamige-chapter-end-${story.id}-${size}`);

            const next = page.locator(`${ROOT} .bk-pager-next`);
            for (let turned = 0; turned < 40 && await next.isEnabled(); turned += 1) await press(page, next, phone);
            const ending = page.locator(`${ROOT} .bk-act-break`);
            await expect(ending).toBeVisible();
            await expect(ending).toContainText('End of Chapter 1');
            await expect.poll(() => page.evaluate(() => {
                const track = document.querySelector('#bk-root .bk-pages').getBoundingClientRect();
                const panel = document.querySelector('#bk-root .bk-act-break').closest('.bk-page').getBoundingClientRect();
                return Math.abs(panel.left - track.left);
            })).toBeLessThan(2);
            await screenshot(page, info, `kamige-chapter-break-${story.id}-${size}`);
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
            await page.goto(new URL(`/?neconyanView=boxes-and-kitties&campaign=${id}`, page.url()).href);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#sb-topbar-title')).toContainText('Kamige™ Maker');
            await expect(page.locator('body')).toHaveAttribute('data-neconyan-chat-mode', 'kamige-maker');
            expect(errors).toEqual([]);
        });
    }
}
