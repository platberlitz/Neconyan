/* global document, window, requestAnimationFrame */
import { expect } from '@playwright/test';
import { ROOT, goToChoice, goToChoicesPage, goToSetupStep, press } from './boxes-and-kitties-e2e-helpers.js';

// Steps the Kamige Maker browser tests share.

/** The right answer to each bundled question, by its words: a wrong one would cost tries and still let the scene go on. */
const ANSWERS = [[/twelfth chair/i, 'npc:rumia-rudd'], [/forget/i, 'item:well-water'], [/What proves the van never re/i, 'item:mileage-book'], [/lamp go out|engineer explains/i, 'The lamp was put out by hand.']];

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

/** Opens the picker, picks the first of `wanted` ('item:KEY', 'fact:ID', 'npc:ID', or words it shows) on offer and shows it. */
export async function showEvidence(page, phone, wanted) {
    const show = page.locator(`${ROOT} .bk-hearing-present`);
    await goToChoice(page, show, phone);
    await press(page, show, phone);
    const options = page.locator(`${ROOT} .bk-present-option`);
    await expect(options.first()).toBeVisible();
    const held = await options.evaluateAll(nodes => nodes.map(node => ({ id: node.dataset.bkPresent, words: node.textContent })));
    const pick = wanted.map(entry => held.find(({ id, words }) => id === entry || words.includes(entry))?.id).find(Boolean);
    expect(pick, `one of ${wanted} among ${JSON.stringify(held)}`).toBeTruthy();
    await press(page, page.locator(`${ROOT} .bk-present-option[data-bk-present="${pick}"]`), phone);
    await press(page, page.locator(`${ROOT} .bk-present-send`), phone);
}

/** Reads a stage card away, when one is up. */
export async function closeStageCard(page, phone) {
    const go = page.locator(`${ROOT} .bk-stagecard button`);
    while (await go.count()) await press(page, go.first(), phone);
}

export async function checkTravellingInvite(page, phone, name) {
    await goToChoicesPage(page, phone);
    const choices = page.locator(`${ROOT} .bk-page--choices`);
    const party = choices.getByRole('button', { name: 'My party', exact: true, includeHidden: true });
    await goToChoice(page, party, phone);
    await press(page, party, phone);
    const chat = page.getByRole('dialog', { name: 'My party' });
    await expect(chat.getByRole('button').filter({ hasText: name }).getByText('Travelling', { exact: true })).toBeVisible();
    await press(page, chat.getByRole('button', { name: 'Leave', exact: true }), phone);
    await expect(chat).toHaveCount(0);
}

/** Presses what the scene still needs: a line, an answer, a person, then Move on. */
export async function playOne(page, phone, turn) {
    await closeStageCard(page, phone);
    await goToChoicesPage(page, phone);
    const open = selector => page.locator(`${ROOT} .bk-page--choices ${selector}`);
    const pick = async choice => {
        await goToChoice(page, choice, phone);
        await press(page, choice, phone);
    };
    const line = open('.bk-talk-lines .bk-plaque:not([disabled])').filter({ hasNotText: /Trade a dry remark|Ask what they noticed|Pause and weigh|Check whether anyone else/ });
    if (await line.count()) return pick(line.first());
    const leave = open('.bk-talk-leave:not([disabled])');
    if (await leave.count()) return pick(leave.first());
    const present = open('.bk-hearing-present:not([disabled])');
    if (await present.count()) {
        const asked = await open('.bk-hearing-head').innerText();
        await showEvidence(page, phone, ANSWERS.filter(([question]) => question.test(asked)).map(([, answer]) => answer));
        return expect(open('.bk-hearing-head')).toContainText(/you worked it out|their account is broken/i);
    }
    const hearing = open('.bk-plaque-plain[data-bk-kind="hearing"]:not([disabled])');
    if (await hearing.count()) return pick(hearing.first());
    const answer = open('.bk-plaque-plain[data-bk-kind="decision"]:not([disabled])');
    if (await answer.count()) return pick(answer.first());
    // The Game Master always has something to say, so a chat with them never moves the scene on.
    const people = open('.bk-talk-chip:not(.bk-my-party):not([disabled])').filter({ hasNotText: '(GM)' });
    const count = await people.count();
    if (count) return pick(people.nth(turn % count));
    return pick(open('.bk-plaque-plain[data-bk-kind="scene-on"]:not([disabled])').first());
}

/** Makes one press and waits for both the saved turn and the new page. */
export async function follow(page, act, campaignId = null) {
    const choices = page.locator(`${ROOT} .bk-page--choices`);
    const markup = () => choices.evaluateAll(pages => pages.map(card => card.innerHTML));
    const saved = id => page.evaluate(async id => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        const api = createApi({ kind: () => 'kamige' });
        const campaignId = id || (await api.overview()).active[0].id;
        const { state } = await api.campaign(campaignId);
        return { campaignId, seq: state.seq, turn: state.turn, phase: state.phase };
    }, id);
    const turn = await saved(campaignId);
    const before = JSON.stringify(await markup());
    await act();
    await expect.poll(async () => {
        const state = await saved(turn.campaignId);
        if (state.seq <= turn.seq) return false;
        if (await phase(page) === 'awaiting-advance') return true;
        if (state.phase === 'narrating') {
            return new RegExp(`Turn ${state.turn + 1}\\b`).test(await page.locator(`${ROOT} .bk-topbar-meta`).first().textContent());
        }
        return JSON.stringify(await markup()) !== before && await choices.locator('button:not([disabled])').count() > 0;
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

/** Waits until something has stopped scrolling, which a smooth scroll does not tell in any other way. */
export async function atRest(page, selector) {
    const where = () => page.locator(selector).evaluate(node => node.scrollTop);
    let last = -1;
    await expect.poll(async () => {
        const now = await where();
        const still = now === last;
        last = now;
        return still;
    }, { intervals: [150] }).toBe(true);
}

/**
 * Presses a button that scrolls, where it stands on the screen, and waits until the scroll has begun and ended.
 * tap() and click() first bring a sticky button 'into view', which scrolls the page themselves and can take the button away.
 */
export async function scrollsOn(page, selector, target, phone) {
    const scroller = page.locator(selector);
    const before = await scroller.evaluate(node => {
        window.bkScrollEnded = false;
        node.addEventListener('scrollend', () => { window.bkScrollEnded = true; }, { once: true });
        return node.scrollTop;
    });
    const spot = await target.evaluate(node => {
        const box = node.getBoundingClientRect();
        const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        return { ...at, free: node.contains(document.elementFromPoint(at.x, at.y)) };
    });
    expect(spot.free, 'nothing lies over the button').toBe(true);
    await (phone ? page.touchscreen.tap(spot.x, spot.y) : page.mouse.click(spot.x, spot.y));
    await expect.poll(() => page.evaluate(() => window.bkScrollEnded)).toBe(true);
    expect(await scroller.evaluate(node => node.scrollTop)).toBeGreaterThan(before);
}

/** Setup scrolls as a whole: its bar stays on screen and says when a step goes on. Resolves to '' when all is well. */
export const setupCue = page => page.evaluate(() => {
    const root = document.querySelector('#bk-root');
    if (root.getAnimations({ subtree: true }).some(item => item.playState === 'running' && Number.isFinite(item.effect?.getComputedTiming().endTime))) return 'still moving';
    const bar = root.querySelector('.bk-setup-pager .bk-pager-bar').getBoundingClientRect();
    if (bar.bottom > window.innerHeight + 1) return 'the bar is off the screen';
    const middles = [...root.querySelectorAll('.bk-setup-pager .bk-pager-bar button')].map(node => node.getBoundingClientRect())
        .filter(box => box.width).map(box => box.top + box.height / 2);
    if (Math.max(...middles) - Math.min(...middles) > 4) return 'the bar takes two rows';
    const next = root.querySelector('.bk-setup-pager .bk-pager-next').getBoundingClientRect();
    if (next.width && bar.right - next.right > 24) return 'Next has left its place at the end of the bar';
    const more = root.querySelector('.bk-setup-pager .bk-more-below');
    const below = root.scrollHeight - root.clientHeight - root.scrollTop > 4;
    const box = more?.getBoundingClientRect();
    if (below !== Boolean(box?.width)) return below ? 'more below, and no sign of it' : 'a sign with nothing below';
    if (below && (box.height < 44 || box.left < bar.left || box.right > bar.right + 1 || box.bottom > window.innerHeight)) return 'the sign itself is cut';
    for (const step of root.querySelectorAll('.bk-wizard-step')) {
        const edge = step.getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(step.querySelector('.bk-wizard-label'));
        for (const line of words.getClientRects()) {
            if (line.left - edge.left < 2 || edge.right - line.right < 2 || edge.bottom - line.bottom < 2) return `${step.textContent} touches its button`;
        }
        const style = window.getComputedStyle(step);
        if (edge.width < 60 && parseFloat(style.borderTopLeftRadius) > 16) return `${step.textContent} is cut by the round`;
    }
    return '';
});

/** Whether something stands wholly inside the open page's own window. */
export const wholeInPage = (page, selector) => page.evaluate(wanted => {
    const open = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]').getBoundingClientRect();
    const box = [...document.querySelectorAll(wanted)].find(node => node.getClientRects().length)?.getBoundingClientRect();
    return Boolean(box) && box.top >= open.top - 1 && box.bottom <= open.bottom + 1;
}, selector);

/** Begins a bundled story from the open kamige Hall and waits for its first page. */
export async function beginStory(page, title, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: title }).first(), phone);
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    const [begun] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/boxes-and-kitties/begin'),
        press(page, page.locator(`${ROOT} .bk-begin`), phone),
    ]);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await settled(page);
    const { campaignId } = await begun.json();
    return campaignId;
}

/** Where the narrator's face is, as the top of the standing picture, and what is laid over the story now. */
export const faceAndWords = page => page.evaluate(() => {
    const pictures = [...document.querySelectorAll('#bk-root .bk-actor-slot img')].filter(img => img.getClientRects().length);
    const picture = pictures.map(img => img.getBoundingClientRect()).sort((a, b) => b.height - a.height)[0];
    const stage = document.querySelector('#bk-root .bk-stage').getBoundingClientRect();
    // From the hair to the chin on the house pictures, across the whole stage.
    const face = { top: picture.top + picture.height * 0.09, bottom: picture.top + picture.height * 0.176, left: stage.left, right: stage.right };
    const over = [...document.querySelectorAll('#bk-root .bk-stagecard, #bk-root .bk-page--choices[data-bk-active="true"] > *')]
        .filter(node => node.getClientRects().length)
        .filter(node => {
            const page = node.closest('.bk-page')?.getBoundingClientRect() ?? { top: 0 };
            const box = node.getBoundingClientRect();
            return Math.max(box.top, page.top) < face.bottom && box.bottom > face.top && box.left < face.right && box.right > face.left;
        }).map(node => node.textContent.trim().slice(0, 60));
    return { face, over };
});

/** Turns pages until the open one says this. */
export async function turnTo(page, phone, text) {
    const open = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
    for (let turned = 0; turned < 40 && !(await open.innerText()).includes(text); turned++) await press(page, page.locator(`${ROOT} .bk-pager-next`), phone);
    await expect(open).toContainText(text);
}

/** The last page of a story written ahead: its own words, one paragraph to a line, and nothing about a model. */
export async function expectWrittenEnding(page, lines) {
    const ending = page.locator(`${ROOT} .bk-ending`);
    await expect(ending).toBeVisible({ timeout: 30000 });
    await expect(ending.locator('.bk-epilogue > p')).toHaveText(lines);
    await expect(ending.locator('.bk-storyteller-notice')).toHaveCount(0);
    const rolled = await ending.locator('.bk-ending-ruling').evaluateAll(nodes => (nodes[0]?.innerText.match(/Rolled \d/g) ?? []).length);
    expect(rolled, 'the roll is told once').toBeLessThanOrEqual(1);
}

/** Presses a last roll and waits until its turn, or the ending, is on the page. */
export async function lastRoll(page, roll) {
    const turn = () => page.evaluate(() => (document.querySelector('#bk-root .bk-table-view') ? document.querySelector('#bk-root .bk-topbar-meta')?.textContent : 'ended'));
    const before = await turn();
    await roll();
    await expect.poll(turn, { timeout: 30000 }).not.toBe(before);
}
