/* global document, getComputedStyle, innerHeight, innerWidth, KeyboardEvent */
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoicesPage, openAccount, openMode, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

// A browser set to 24 px text: the buttons under the story are in sight, or come into sight with the focus; nothing in
// the top bar overlaps or leaves the window, and the sheet's numbers stay in their boxes.

const LAYOUTS = ['classic-adv', 'storybook-folio', 'cinema-dock', 'casebook-column', 'phantom-stage', 'standing-stage', 'pantheon-plaque', 'nvl-overlay', 'tactical-minimal'];
const WINDOWS = [[1280, 900], [800, 600], [780, 420]];

/** Focuses every button under the story in turn and says which a player still cannot see whole or press. */
const outOfReach = page => page.evaluate(async () => {
    const problems = [];
    const left = document.querySelector('#bk-root .bk-left');
    const wanted = '.bk-story-pager .bk-pager-bar button, .bk-reader button, .bk-choices button, .bk-battle button';
    for (const node of left.querySelectorAll(wanted)) {
        const slide = node.closest('.bk-page');
        if (!node.getClientRects().length || node.disabled || (slide && slide.dataset.bkActive !== 'true')) continue;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
        node.focus();
        // Reaching the end takes 'More below' away and the page grows: the button is in sight once that is over.
        await new Promise(done => setTimeout(done, 260));
        const box = node.getBoundingClientRect();
        const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        for (let at = node.parentElement; at; at = at.parentElement) {
            const { overflowX, overflowY } = getComputedStyle(at);
            const frame = at.getBoundingClientRect();
            if (overflowX !== 'visible') { clip.left = Math.max(clip.left, frame.left); clip.right = Math.min(clip.right, frame.right); }
            if (overflowY !== 'visible') { clip.top = Math.max(clip.top, frame.top); clip.bottom = Math.min(clip.bottom, frame.bottom); }
        }
        const words = (node.textContent.trim() || node.getAttribute('aria-label') || node.className).slice(0, 24);
        const sideways = Math.round(Math.max(clip.left - box.left, box.right - clip.right));
        // A card taller than its page cannot be shown whole: its beginning is in sight, and the rest can be scrolled to.
        const tall = box.height > clip.bottom - clip.top;
        let rest = box.bottom - clip.bottom;
        for (let at = node.parentElement; tall && at; at = at.parentElement) {
            if (/auto|scroll/.test(getComputedStyle(at).overflowY)) rest -= at.scrollHeight - at.clientHeight - at.scrollTop;
        }
        const upright = Math.round(tall ? Math.max(clip.top - box.top, box.top + 40 - clip.bottom, rest) : Math.max(clip.top - box.top, box.bottom - clip.bottom));
        if (sideways > 2 || upright > 2) { problems.push(`${words}: ${Math.max(sideways, 0)} px cut sideways, ${Math.max(upright, 0)} px up or down`); continue; }
        const [x, y] = [(box.left + box.right) / 2, (Math.max(box.top, clip.top) + Math.min(box.bottom, clip.bottom)) / 2];
        const over = [[x, y], [box.left + 6, y], [box.right - 6, y]].map(point => document.elementFromPoint(...point)).find(top => !node.contains(top));
        if (over) problems.push(`${words}: under ${String(over.className).slice(0, 40) || over.tagName}`);
    }
    if (left.scrollLeft) problems.push(`the story was pushed ${left.scrollLeft} px sideways`);
    document.activeElement?.blur();
    return problems;
});

/** Opens the table of a kamige, a campaign or a battle, and then sets the browser's text to 24 px. */
async function openTable(app, kind, phone = false) {
    const { page } = await openAccount(app, { phone });
    if (kind === 'kamige') {
        await openKamige(page);
        await beginStory(page, 'Kneading You', phone);
        await closeStageCard(page, phone);
    } else {
        await openMode(page);
        await beginCampaign(page, { phone });
        await waitForChoices(page);
    }
    if (kind === 'battle') {
        await goToChoicesPage(page, phone);
        await page.locator(`${ROOT} .bk-encounter .bk-plaque`)[phone ? 'tap' : 'click']();
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-mode', 'battle', { timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-choices .bk-deck`).first()).toBeVisible({ timeout: 30000 });
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
    return page;
}

for (const kind of ['kamige', 'campaign', 'battle']) {
    test(`large text leaves every button under the story in reach: ${kind}`, async ({ app }, info) => {
        test.setTimeout(270000);
        const page = await openTable(app, kind);
        // The party's badges let a press through, but they would still hide the button they lie on.
        await page.addStyleTag({ content: '#bk-root .bk-party-pips * { pointer-events: auto !important; }' });
        const problems = [];
        for (const pages of kind === 'battle' ? ['the battle'] : ['the story', 'the choices']) {
            if (pages === 'the choices') await goToChoicesPage(page, false);
            for (const [width, height] of WINDOWS) {
                await page.setViewportSize({ width, height });
                for (const layout of LAYOUTS) {
                    await page.evaluate(id => { document.querySelector('#bk-root').dataset.bkLayout = id; }, layout);
                    await settleCssTransitions(page);
                    await settle(page);
                    await settle(page);
                    await screenshot(page, info, `large-${kind}-${pages.slice(4)}-${width}-${layout}`);
                    problems.push(...(await outOfReach(page)).map(problem => `${pages}, ${width}x${height}, ${layout}: ${problem}`));
                }
            }
        }
        expect(problems).toEqual([]);
    });
}
