/* global document, window, requestAnimationFrame */
import { expect } from '@playwright/test';
import { ROOT, goToChoicesPage, press } from './boxes-and-kitties-e2e-helpers.js';

// Steps the Kamige Maker browser tests share.

/** The right answer to each bundled question, by its words: a wrong one would cost tries and still let the scene go on. */
const ANSWERS = [[/twelfth chair/i, 'npc:rumia-rudd'], [/forget/i, 'item:well-water']];

/** Opens the kamige Hall and returns every heading painted on the way. */
export async function openKamige(page) {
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

export const phase = page => page.locator(`${ROOT} .bk-table-view`).getAttribute('data-bk-phase');

export async function settled(page) {
    await expect.poll(() => phase(page), { timeout: 30000 }).toMatch(/^awaiting-/);
}

/** Opens the picker, picks the first of `wanted` ('item:KEY', 'fact:ID', 'npc:ID') on offer and shows it. */
export async function showEvidence(page, phone, wanted) {
    await press(page, page.locator(`${ROOT} .bk-hearing-present`), phone);
    const options = page.locator(`${ROOT} .bk-present-option`);
    await expect(options.first()).toBeVisible();
    const held = await options.evaluateAll(nodes => nodes.map(node => node.dataset.bkPresent));
    const pick = wanted.find(entry => held.includes(entry));
    expect(pick, `one of ${wanted} among ${held}`).toBeTruthy();
    await press(page, page.locator(`${ROOT} .bk-present-option[data-bk-present="${pick}"]`), phone);
    await press(page, page.locator(`${ROOT} .bk-present-send`), phone);
}

/** Presses what the scene still needs: a line, an answer, a person, then Move on. */
export async function playOne(page, phone, turn) {
    await goToChoicesPage(page, phone);
    const open = selector => page.locator(`${ROOT} .bk-page--choices ${selector}`);
    const line = open('.bk-talk-lines .bk-plaque:not([disabled])');
    if (await line.count()) return press(page, line.first(), phone);
    const leave = open('.bk-talk-leave:not([disabled])');
    if (await leave.count()) return press(page, leave.first(), phone);
    const present = open('.bk-hearing-present:not([disabled])');
    if (await present.count()) {
        const asked = await open('.bk-hearing-head').innerText();
        await showEvidence(page, phone, ANSWERS.filter(([question]) => question.test(asked)).map(([, answer]) => answer));
        return expect(open('.bk-hearing-head')).toContainText(/you worked it out/i);
    }
    const hearing = open('.bk-plaque-plain[data-bk-kind="hearing"]:not([disabled])');
    if (await hearing.count()) return press(page, hearing.first(), phone);
    const answer = open('.bk-plaque-plain[data-bk-kind="decision"]:not([disabled])');
    if (await answer.count()) return press(page, answer.first(), phone);
    const people = open('.bk-talk-chip:not([disabled])');
    const count = await people.count();
    if (count) return press(page, people.nth(turn % count), phone);
    return press(page, open('.bk-plaque-plain[data-bk-kind="scene-on"]:not([disabled])').first(), phone);
}

/** Makes one press and waits until the turn the server answered with is on the page. */
export async function follow(page, act) {
    const choices = page.locator(`${ROOT} .bk-page--choices`);
    const before = await choices.innerHTML();
    const [response] = await Promise.all([
        page.waitForResponse(answer => answer.request().method() === 'POST' && /\/(choose|present)$/.test(new URL(answer.url()).pathname), { timeout: 30000 }),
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

/** A page with more below says so with a whole 44 px button; a page without does not. Resolves to '' when all is well. */
export const scrollCue = page => page.evaluate(() => {
    const open = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
    const moving = document.querySelector('.bk-story-pager [data-bk-active="true"]')?.getAnimations({ subtree: true })
        .some(item => item.playState === 'running' && Number.isFinite(item.effect?.getComputedTiming().endTime));
    if (moving) return 'the page is still moving';
    const more = document.querySelector('#bk-root .bk-more-below');
    const below = open.scrollHeight - open.clientHeight - open.scrollTop > 4;
    const box = more?.getBoundingClientRect();
    const seen = Boolean(box?.width) && !more.hidden;
    if (below !== seen) return below ? 'more below, and no sign of it' : 'a sign with nothing below';
    if (seen && (box.height < 44 || box.right > window.innerWidth || box.bottom > window.innerHeight)) return 'the sign itself is cut';
    return below && !open.dataset.bkMore ? 'the edge is sliced' : '';
});

/** Whether something stands wholly inside the open page's own window. */
export const wholeInPage = (page, selector) => page.evaluate(wanted => {
    const open = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]').getBoundingClientRect();
    const box = [...document.querySelectorAll(wanted)].find(node => node.getClientRects().length)?.getBoundingClientRect();
    return Boolean(box) && box.top >= open.top - 1 && box.bottom <= open.bottom + 1;
}, selector);
