/* global document, getComputedStyle, innerHeight, innerWidth */
import path from 'node:path';
import { expect } from '@playwright/test';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoicesPage, openAccount, openMode, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { player } from './boxes-and-kitties-kamige-reader.js';
import { open } from './boxes-and-kitties-kamige-tellings.js';

// From a wide window down to where the phone layout begins, with the app's sidebar open and closed: every choice and
// button of the story column can be seen whole and pressed, and nothing in the top bar overlaps or leaves the window.

const LAYOUTS = ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'casebook-column', 'storybook-folio', 'tactical-minimal', 'cinema-dock'];
const WIDTHS = [1280, 1180, 1100, 1040, 1000, 960, 900, 840, 780, 769];

/** What a player cannot see or press in the story column and the top bar. A button is first scrolled to: up and down, and sideways only in a rail. */
const hiddenParts = page => page.evaluate(() => {
    const problems = new Set();
    const said = node => (node.textContent.trim() || node.getAttribute('aria-label') || node.className).slice(0, 28);
    const clipOf = node => {
        const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        for (let at = node.parentElement; at; at = at.parentElement) {
            const { overflowX, overflowY } = getComputedStyle(at);
            const box = at.getBoundingClientRect();
            if (overflowX !== 'visible') { clip.left = Math.max(clip.left, box.left); clip.right = Math.min(clip.right, box.right); }
            if (overflowY !== 'visible') { clip.top = Math.max(clip.top, box.top); clip.bottom = Math.min(clip.bottom, box.bottom); }
        }
        return clip;
    };
    const scrollTo = node => {
        for (let at = node.parentElement; at; at = at.parentElement) {
            // A rail, such as the fighters in a battle, is made to be swiped sideways.
            if (at.matches('.bk-rail')) at.scrollLeft += node.getBoundingClientRect().left - at.getBoundingClientRect().left - 4;
            if (!/auto|scroll/.test(getComputedStyle(at).overflowY) || at.scrollHeight <= at.clientHeight + 1) continue;
            const [box, frame] = [node.getBoundingClientRect(), at.getBoundingClientRect()];
            at.scrollTop += (box.top + box.bottom) / 2 - (Math.max(frame.top, 0) + Math.min(frame.bottom, innerHeight)) / 2;
        }
    };
    const root = document.querySelector('#bk-root');
    for (const node of root.querySelectorAll('.bk-left button, .bk-topbar button')) {
        const page = node.closest('.bk-page');
        if (!node.getClientRects().length || (page && page.dataset.bkActive !== 'true') || node.closest('.bk-menu')) continue;
        scrollTo(node);
        const box = node.getBoundingClientRect();
        const clip = clipOf(node);
        const cut = Math.max(clip.left - box.left, box.right - clip.right, clip.top - box.top, box.bottom - clip.bottom);
        // A fighter's portrait lifts two pixels under the pointer.
        if (cut > 2.5) { problems.add(`${said(node)}: ${Math.round(cut)} px cut off`); continue; }
        if (getComputedStyle(node).pointerEvents === 'none') continue;
        const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
        for (const [px, py] of [[x, y], [box.left + 6, y], [box.right - 6, y], [x, box.top + 6], [x, box.bottom - 6]]) {
            const top = document.elementFromPoint(px, py);
            if (top !== node && !node.contains(top)) { problems.add(`${said(node)}: under ${top?.className || top?.tagName}`); break; }
        }
    }
    // The top bar: the words of its parts, or the whole button.
    const parts = [...root.querySelectorAll('.bk-topbar button, .bk-topbar :is(.bk-topbar-title, .bk-topbar-meta, .bk-topbar-clocks, .bk-tier-badge)')]
        .filter(node => !node.closest('.bk-menu') && node.getClientRects().length && node.textContent.trim() + (node.ariaLabel ?? ''))
        .map(node => {
            const box = node.getBoundingClientRect();
            return { node, box: { left: box.left, right: Math.max(box.right, getComputedStyle(node).overflowX === 'visible' ? box.left + node.scrollWidth : 0), top: box.top, bottom: box.bottom } };
        }).filter(({ box }) => box.right - box.left > 1);
    for (const [at, { node, box }] of parts.entries()) {
        if (box.right > innerWidth + 1 || box.left < root.getBoundingClientRect().left - 1) problems.add(`top bar, ${said(node)}: off the edge`);
        for (const other of parts.slice(at + 1)) {
            if (node.contains(other.node) || other.node.contains(node)) continue;
            if (Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left) > 1 && Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top) > 1) problems.add(`top bar, ${said(node)} and ${said(other.node)} overlap`);
        }
    }
    return [...problems];
});

/** A game with long choices on the table: a kamige's second chapter, a new campaign, or a battle in one. */
async function openTable(app, page, kind) {
    if (kind !== 'kamige') {
        await openMode(page);
        await beginCampaign(page, {});
        await waitForChoices(page);
    } else {
        await openKamige(page);
        await beginStory(page, 'Kneading You', false);
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const { id } = (await (await page.request.get(new URL('/api/boxes-and-kitties/overview?kind=kamige', page.url()).href)).json()).active[0];
        const run = open(root, id);
        playKamige(run, player(run.world, {}), { solve: true, tell: false, until: state => state.phase === 'awaiting-choice' && state.act === 2 && (state.choices?.offered?.length ?? 0) > 1 });
        await page.goto(new URL(`/?neconyanView=kamige-maker&campaign=${id}`, page.url()).href);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await settled(page);
        await closeStageCard(page, false);
    }
    await goToChoicesPage(page, false);
    if (kind !== 'battle') return;
    await page.locator(`${ROOT} .bk-encounter .bk-plaque`).click();
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-mode', 'battle', { timeout: 30000 });
    await expect(page.locator(`${ROOT} .bk-choices .bk-deck`).first()).toBeVisible({ timeout: 30000 });
}

for (const kind of ['kamige', 'campaign', 'battle']) {
    test(`every button of the table can be seen in a narrow window: ${kind}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone: false });
        await openTable(app, page, kind);
        const toggle = page.locator('#neconyan-sidebar-toggle');
        const problems = [];
        for (const sidebar of ['open', 'closed']) {
            await page.setViewportSize({ width: 1280, height: 900 });
            if (sidebar === 'closed') {
                await toggle.click();
                await expect(toggle).toHaveAttribute('aria-label', 'Expand sidebar');
            }
            for (const width of WIDTHS) {
                await page.setViewportSize({ width, height: 900 });
                for (const layout of LAYOUTS) {
                    await page.locator(ROOT).evaluate((node, value) => { node.dataset.bkLayout = value; }, layout);
                    await settle(page);
                    const found = await hiddenParts(page);
                    problems.push(...found.map(problem => `${width} px, sidebar ${sidebar}, ${layout}: ${problem}`));
                    if ([1280, 1000, 900, 780].includes(width)) await screenshot(page, info, `${kind}-${width}-${sidebar}-${layout}`);
                }
            }
        }
        expect(problems).toEqual([]);
    });
}

test('Bonds opens and closes again in a window between a phone and a desktop', async ({ app }, info) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: false });
    await openTable(app, page, 'kamige');
    for (const width of [1000, 780]) {
        await page.setViewportSize({ width, height: 900 });
        const opens = id => page.locator(`${ROOT} .bk-bonds-switch-btn[data-bk-opens="${id}"]`);
        // Its word may be hidden for want of room, but is still read out.
        await expect(opens('bonds')).toHaveAccessibleName(/^Bonds/);
        await opens('bonds').click();
        await expect(page.locator(`${ROOT} .bk-bonds`)).toBeVisible();
        await screenshot(page, info, `narrow-bonds-${width}`);
        await opens('story').click();
        await expect(page.locator(`${ROOT} .bk-bonds`)).toBeHidden();
        // The sheet is still there, beside the story or below it.
        await page.locator(`${ROOT} .bk-sheet-holder h2, ${ROOT} .bk-sheet-holder .bk-name`).first().scrollIntoViewIfNeeded();
        await expect(page.locator(`${ROOT} .bk-sheet-holder`)).toContainText('Wren Ashdown');
        await expect(page.locator(`${ROOT} .bk-sheet-holder`)).toBeInViewport();
    }
});
