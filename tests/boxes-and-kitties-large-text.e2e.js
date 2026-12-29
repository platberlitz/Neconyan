/* global document, getComputedStyle, innerHeight, innerWidth, KeyboardEvent, NodeFilter, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { PNG } from 'pngjs';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, chooseBest, goToChoice, goToChoicesPage, goToSetupStep, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, follow, lastRoll, openKamige, phase, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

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
        // Only words in sight count: a long name may end in dots inside its own box.
        let spill = 0;
        const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(texts.currentNode);
            const ink = range.getBoundingClientRect();
            const holder = texts.currentNode.parentElement;
            if (!ink.width || (holder !== node && getComputedStyle(holder).overflowX !== 'visible')) continue;
            spill = Math.max(spill, Math.round(Math.max(box.left - ink.left, ink.right - box.right)));
        }
        if (spill > 2) { problems.push(`${words}: its words leave the button by ${spill} px`); continue; }
        const [x, y] = [(box.left + box.right) / 2, (Math.max(box.top, clip.top) + Math.min(box.bottom, clip.bottom)) / 2];
        const over = [[x, y], [box.left + 6, y], [box.right - 6, y]].map(point => document.elementFromPoint(...point)).find(top => !node.contains(top));
        if (over) problems.push(`${words}: under ${String(over.className).slice(0, 40) || over.tagName}`);
    }
    // The place's name stands beside or above the story of NVL Overlay, never behind it.
    const name = document.createRange();
    const plate = document.querySelector('#bk-root[data-bk-layout=\'nvl-overlay\']:not([data-bk-mode=\'battle\']) .bk-stage-plate');
    if (plate) {
        name.selectNodeContents(plate);
        const [text, story] = [name, left.querySelector('.bk-manuscript')].map(node => node.getBoundingClientRect());
        const hidden = Math.round(story.right - text.left);
        if (hidden > 12 && story.top < text.bottom - 1) problems.push(`the name of the place: ${hidden} px behind the story`);
    }
    if (left.scrollLeft) problems.push(`the story was pushed ${left.scrollLeft} px sideways`);
    document.activeElement?.blur();
    return problems;
});

/** What overlaps or leaves its place in the top bar and in the sheet's numbers. */
const outOfPlace = page => page.evaluate(() => {
    const problems = [];
    const words = node => (node.textContent.trim() || node.getAttribute('aria-label') || node.className).slice(0, 24);
    const ink = node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        const { overflowX } = getComputedStyle(node);
        const own = node.getBoundingClientRect();
        return overflowX === 'visible' ? box : { left: Math.max(box.left, own.left), right: Math.min(box.right, own.right), top: box.top, bottom: box.bottom, width: box.width };
    };
    const bar = document.querySelector('#bk-root .bk-topbar');
    const frame = bar.getBoundingClientRect();
    const parts = [...bar.querySelectorAll('button, .bk-topbar-title, .bk-topbar-meta, .bk-topbar-clocks, .bk-badge')]
        .filter(node => node.getClientRects().length && !getComputedStyle(node).clipPath.startsWith('inset') && ink(node).width > 0)
        .map(node => ({ node, box: node.matches('button, .bk-badge') ? node.getBoundingClientRect() : ink(node) }));
    for (const { node, box } of parts) {
        const out = Math.round(Math.max(frame.left - box.left, box.right - Math.min(frame.right, innerWidth)));
        if (out > 0) problems.push(`top bar, ${words(node)}: ${out} px outside`);
        const tall = Math.round(Math.max(frame.top - box.top, box.bottom - frame.bottom));
        if (tall > 2) problems.push(`top bar, ${words(node)}: ${tall} px above or below`);
        for (const other of parts) {
            if (other.node === node || !(node.compareDocumentPosition(other.node) & 4) || node.contains(other.node)) continue;
            const across = Math.round(Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left));
            const down = Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top);
            if (across > 1 && down > 3) problems.push(`top bar, ${words(node)}: ${across} px over ${words(other.node)}`);
        }
    }
    for (const node of document.querySelectorAll('#bk-root .bk-right :is(.bk-vital, .bk-vital *)')) {
        if (!node.getClientRects().length || ![...node.childNodes].some(child => child.nodeType === 3 && child.data.trim())) continue;
        const holder = node.closest('.bk-vital').getBoundingClientRect();
        const box = ink(node);
        const out = Math.round(Math.max(holder.left - box.left, box.right - holder.right, holder.top - box.top, box.bottom - holder.bottom));
        if (out > 1) problems.push(`sheet, ${words(node)}: ${out} px outside its box`);
    }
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
        const fight = page.locator(`${ROOT} .bk-encounter button.bk-plaque`);
        await goToChoicesPage(page, phone);
        await goToChoice(page, fight, phone);
        await press(page, fight, phone);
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
                    problems.push(...[...await outOfPlace(page), ...await outOfReach(page)].map(problem => `${pages}, ${width}x${height}, ${layout}: ${problem}`));
                }
            }
        }
        expect(problems).toEqual([]);
    });
}

/** A difficulty that takes no room, and is still there to be read aloud. */
const titleFirst = page => page.locator(`${ROOT} .bk-topbar .bk-tier-badge`).evaluate(badge =>
    badge.getBoundingClientRect().width <= 2 && getComputedStyle(badge).display !== 'none' && badge.textContent !== '');

/** What lies over a face or the place's title, a title broken inside a word, and lines of the open page cut by the buttons. */
const covered = page => page.evaluate(() => {
    const root = document.querySelector('#bk-root');
    const problems = [];
    const card = root.querySelector('.bk-manuscript > .bk-table-notice .bk-storyteller-notice')?.getBoundingClientRect();
    const over = (a, b) => a && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const lines = node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()].filter(box => box.width && box.height);
    };
    const faces = [...root.querySelectorAll('.bk-actor-slot[data-bk-fit="head"]:not([hidden])')].map(slot => {
        const box = slot.getBoundingClientRect();
        const [x, y, size] = ['x', 'y', 's'].map(name => parseFloat(slot.style.getPropertyValue(`--bk-head-${name}`)));
        return { left: box.left + x - size * 0.35, right: box.left + x + size * 0.35, top: box.top + y, bottom: box.top + y + size };
    });
    if (faces.some(face => over(card, face))) problems.push('the notice covers a face');
    const title = root.querySelector('.bk-scene-title');
    if (lines(title).some(line => over(card, line))) problems.push('the notice covers the title');
    const text = title.firstChild;
    for (const word of text.data.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        if (range.getClientRects().length > 1) problems.push(`the title breaks inside ${word[0]}`);
    }
    const track = root.querySelector('.bk-story-pager .bk-pages').getBoundingClientRect();
    for (const node of root.querySelectorAll('.bk-page[data-bk-active="true"] :is(.bk-bubble-text, .bk-plaque-text)')) {
        if (lines(node).some(line => line.top < track.top - 2 || line.bottom > track.bottom + 2)) problems.push(`cut: ${node.textContent.slice(0, 40)}`);
    }
    return { faces: faces.length, problems };
});

/** What the notice host meets now, for a message that names the cause. */
const meetings = page => page.evaluate(() => {
    const root = document.querySelector('#bk-root');
    const host = root.querySelector('.bk-manuscript > .bk-table-notice');
    const box = host?.getBoundingClientRect();
    const r = Math.round;
    const over = b => box && Math.min(box.right, b.right) - Math.max(box.left, b.left) > 0 && Math.min(box.bottom, b.bottom) - Math.max(box.top, b.top) > 0;
    const show = ({ left, top, right, bottom }) => `${r(left)},${r(top)}-${r(right)},${r(bottom)}`;
    const met = [...root.querySelectorAll('.bk-actor-slot[data-bk-fit="head"]:not([hidden]), .bk-pip-portrait, .bk-crest, .bk-stage-crest, .bk-party-pips, .bk-pip-tile')]
        .map(node => ({ node, rect: node.getBoundingClientRect() }))
        .filter(({ rect }) => over(rect))
        .map(({ node, rect }) => `${node.className} ${show(rect)}`);
    return { tight: host?.dataset.bkTight ?? '', side: host?.dataset.bkSide ?? '', host: box && show(box), met };
});

/** Counts how often a page is measured from here on: each reading makes the browser lay the page out. */
async function countProbes(page) {
    await page.evaluate(() => {
        window.bkProbes = 0;
        if (window.bkProbeWatch) return;
        window.bkProbeWatch = true;
        const { get } = Object.getOwnPropertyDescriptor(window.Element.prototype, 'scrollHeight');
        Object.defineProperty(window.Element.prototype, 'scrollHeight', {
            configurable: true,
            get() {
                if (this.classList.contains('bk-page') && !this.dataset.bkPageIndex) window.bkProbes += 1;
                return get.call(this);
            },
        });
    });
    return () => page.evaluate(() => window.bkProbes);
}

for (const [width, height] of [[852, 393], [360, 640]]) test(`at large text a ${width}x${height} phone keeps one row of page buttons in place, and every page is whole`, async ({ app }, info) => {
    test.setTimeout(240000);
    const page = await openTable(app, 'campaign', true);
    await page.setViewportSize({ width, height });
    await settleCssTransitions(page);
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    while (await previous.isEnabled()) await previous.tap();
    const places = new Set();
    const kinds = new Set();
    for (let turned = 0; turned < 60; turned++) {
        await expect.poll(async () => (await covered(page)).problems, { message: `page ${turned + 1}` }).toEqual([]);
        const row = await page.locator(`${ROOT} .bk-story-pager`).evaluate(host => {
            const buttons = [...host.querySelectorAll(':is(.bk-pager-bar, .bk-reader) button')].filter(button => button.getClientRects().length);
            const boxes = buttons.map(button => button.getBoundingClientRect());
            const at = name => ['x', 'y'].map(axis => Math.round(host.querySelector(name).getBoundingClientRect()[axis]));
            return {
                place: JSON.stringify([at('.bk-pager-prev'), at('.bk-pager-next')]),
                oneRow: Math.max(...boxes.map(box => box.top + box.height / 2)) - Math.min(...boxes.map(box => box.top + box.height / 2)) <= 1,
                large: boxes.every(box => box.width >= 43.5 && box.height >= 43.5),
                above: Math.max(...boxes.map(box => box.bottom)) <= host.closest('.bk-table-view').querySelector('.bk-tabs').getBoundingClientRect().top + 1,
                scrolled: host.closest('.bk-scroll').scrollTop,
                named: buttons.every(button => button.getAttribute('aria-label') || button.textContent.trim()),
            };
        });
        places.add(row.place);
        expect(row).toEqual({ place: row.place, oneRow: true, large: true, above: true, scrolled: 0, named: true });
        kinds.add(await page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active='true']`).getAttribute('data-bk-page-kind'));
        if (turned === 0) await screenshot(page, info, `large-first-page-${width}`);
        if (!await next.isEnabled()) break;
        const counter = page.locator(`${ROOT} .bk-pager-counter`);
        const [at, all] = (await counter.textContent()).split('/').map(Number);
        const probes = await countProbes(page);
        await next.tap();
        await expect(counter, 'one tap turns one page').toHaveText(new RegExp(`^\\s*${at + 1}\\s*/\\s*${all}\\s*$`));
        await settle(page);
        expect(await counter.textContent()).toContain(`${at + 1}`);
        expect(await probes(), 'turning a page does not lay the whole turn out again').toBeLessThanOrEqual(12);
    }
    expect(kinds.size, 'story and choices').toBeGreaterThan(1);
    expect([...places], 'Previous and Next stay where they are').toHaveLength(1);
    await screenshot(page, info, `large-last-page-${width}`);
    // The last choice is whole and can be used.
    const last = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active='true'] button.bk-plaque:enabled`).last();
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await last.tap();
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-mode', 'battle', { timeout: 30000 });
});

/** Turns from the open page to the last one. Every page must be whole, and the page buttons on screen without scrolling. */
async function walkPages(page, onPage = async () => {}) {
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    const words = [];
    for (let turned = 0; turned < 60; turned++) {
        await expect.poll(() => page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`).evaluate(slide => {
            const button = slide.closest('.bk-story-pager').querySelector('.bk-pager-next').getBoundingClientRect();
            return {
                over: Math.max(0, slide.scrollHeight - slide.clientHeight - 1),
                full: slide.classList.contains('bk-page--full-content'),
                next: button.width > 0 && button.bottom <= slide.closest('.bk-table-view').querySelector('.bk-tabs').getBoundingClientRect().top + 1,
                scrolled: slide.closest('.bk-scroll').scrollTop,
            };
        }), { message: `page ${turned + 1}` }).toEqual({ over: 0, full: false, next: true, scrolled: 0 });
        words.push(await page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`).innerText());
        if (await onPage(words.at(-1)) === false || !await next.isEnabled()) break;
        await next.tap();
    }
    return words;
}

/** Reading and page buttons that show neither an icon nor a word. */
const blankButtons = page => page.locator(`${ROOT} .bk-story-pager`).evaluate(pager => [...pager.querySelectorAll('.bk-pager-bar button, .bk-reader button')]
    .filter(node => node.getClientRects().length)
    .filter(node => ![...node.querySelectorAll('i, svg')].some(icon => icon.getBoundingClientRect().width > 1)
        && ![...node.querySelectorAll('span')].some(span => span.textContent.trim() && parseFloat(getComputedStyle(span).fontSize) > 1 && span.getBoundingClientRect().width > 1))
    .map(node => node.getAttribute('aria-label') || node.textContent));

/** Sends a typed move from the writing sheet and waits for the finished turn. */
async function typedMove(page, words) {
    const pill = page.locator(`${ROOT} .bk-story-pager :is(.bk-act-speak-pill, .bk-free-action-pill):not([hidden])`).first();
    await goToChoice(page, pill, true);
    await pill.tap();
    await page.locator('#bk-free-action-input').fill(words);
    const meta = page.locator(`${ROOT} .bk-topbar-meta`);
    const turn = Number((await meta.textContent()).match(/Turn (\d+)/)[1]);
    await page.locator('.bk-free-action-submit').tap();
    const table = page.locator(`${ROOT} .bk-table-view`);
    await expect(meta).toContainText(`Turn ${turn + 1}`, { timeout: 60000 });
    await expect(table).toHaveAttribute('data-bk-phase', 'awaiting-choice', { timeout: 60000 });
}

for (const kind of ['kamige', 'campaign']) test(`on a small phone at large text a notice, the ruling and the story fit in every layout: ${kind}`, async ({ app }, info) => {
    test.setTimeout(420000);
    const { page } = await openAccount(app, { phone: true });
    if (kind === 'kamige') {
        await openKamige(page);
        await beginStory(page, 'Twelve for Supper', true);
        await closeStageCard(page, true);
    } else {
        await openMode(page);
        await beginCampaign(page, { phone: true });
        await waitForChoices(page);
    }
    await typedMove(page, 'I walk to the window, wipe the rain from the glass and look for anyone moving inside.');
    // Opened at this size, not resized into it.
    await press(page, page.getByRole('button', { name: 'Back to the Hall' }), true);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
    await press(page, page.getByRole('button', { name: /^Continue / }).first(), true);
    await settled(page);
    await closeStageCard(page, true);
    const notice = page.locator(`${ROOT} .bk-manuscript > .bk-table-notice`);
    await expect(notice.locator('.bk-storyteller-notice')).toBeVisible();
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    for (const layout of LAYOUTS) {
        await page.evaluate(id => { document.querySelector('#bk-root').dataset.bkLayout = id; }, layout);
        await settleCssTransitions(page);
        await settle(page);
        await expect(async () => {
            if (await previous.isEnabled()) await previous.tap();
            await expect(previous).toBeDisabled({ timeout: 300 });
        }).toPass({ timeout: 30000 });
        // Two lines, or whole where it covers nobody: either way every face stays clear and the words stay whole.
        await expect.poll(() => notice.evaluate(host => {
            if ('bkTight' in host.dataset) return 'tight';
            const box = host.getBoundingClientRect();
            const met = [...host.closest('#bk-root').querySelectorAll('.bk-actor-slot[data-bk-fit="head"]:not([hidden]), .bk-pip-portrait, .bk-crest, .bk-stage-crest, .bk-party-pips, .bk-pip-tile')]
                .filter(node => { const b = node.getBoundingClientRect(); return Math.min(box.right, b.right) - Math.max(box.left, b.left) > 0 && Math.min(box.bottom, b.bottom) - Math.max(box.top, b.top) > 0; })
                .map(node => node.className);
            return `loose ${Math.round(box.left)},${Math.round(box.top)}-${Math.round(box.right)},${Math.round(box.bottom)} over ${met.join(' | ') || 'nobody'}`;
        }), { message: layout }).toMatch(/^(tight|loose .* over nobody)$/);
        if (!await notice.evaluate(node => 'bkTight' in node.dataset)) expect((await covered(page)).problems, `${layout}: a whole notice covers nobody`).toEqual([]);
        let turned = 0;
        await walkPages(page, () => ++turned < 4);
        for (const name of ['Storyteller model', 'Connections']) await notice.getByRole('button', { name, exact: true }).tap({ trial: true });
        expect(await blankButtons(page), layout).toEqual([]);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', layout);
        await screenshot(page, info, `small-notice-${kind}-${layout}`);
    }
});

const REFUSED = 'The server could not take this move just now. Wait a moment, then send it again.';

/** Waits for a refusal and reports whether every line of it is in view on the open page, with nothing over it. */
async function refusalShown(page) {
    const line = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"] .bk-press-refused`);
    await expect(line).toHaveText(REFUSED);
    await settle(page);
    return line.evaluate(node => {
        const words = document.createRange();
        words.selectNodeContents(node);
        const lane = node.closest('.bk-pages').getBoundingClientRect();
        const lines = [...words.getClientRects()];
        return {
            whole: lines.length > 0 && lines.every(box => box.top >= lane.top - 1 && box.bottom <= lane.bottom + 1 && box.left >= 0 && box.right <= innerWidth),
            clear: lines.every(box => node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))),
            single: document.querySelectorAll('#bk-root .bk-press-failed').length === 0,
        };
    });
}

test('sideways the writing buttons stay the same, and the choices are fitted again after each use', async ({ app }, info) => {
    test.setTimeout(240000);
    const page = await openTable(app, 'campaign', true);
    const pill = page.locator(`${ROOT} .bk-story-pager .bk-free-action-pill:not([hidden])`).first();
    const say = page.locator(`${ROOT} .bk-story-pager .bk-say-pill:not(.bk-act-speak-pill)`).first();
    const sheet = page.locator('dialog.bk-action-sheet[open]');
    for (const zoom of ['100%', '150%']) {
        // The phone is turned after the story was opened upright.
        await page.setViewportSize({ width: 393, height: 852 });
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await settle(page);
        await page.setViewportSize({ width: 852, height: 393 });
        await settle(page);
        const whole = async step => {
            await expect.poll(() => page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`).evaluate(slide => {
                const lane = slide.parentElement.getBoundingClientRect();
                return {
                    over: Math.max(0, slide.scrollHeight - slide.clientHeight - 1), full: slide.classList.contains('bk-page--full-content'),
                    cut: [...slide.querySelectorAll('button, .bk-say-chip')].filter(node => node.getClientRects().length)
                        .filter(node => node.getBoundingClientRect().bottom > lane.bottom + 1.5).map(node => node.textContent.trim()),
                };
            }), { message: `${step} at ${zoom}` }).toEqual({ over: 0, full: false, cut: [] });
        };
        const buttons = () => page.locator(`${ROOT} .bk-story-pager :is(.bk-act-speak-pill, .bk-free-action-pill, .bk-say-pill):not([hidden])`).evaluateAll(nodes => nodes.map(node => node.textContent.trim()));
        await goToChoice(page, pill, true);
        const before = await buttons();
        expect(before).toEqual(['Own action', 'Add a spoken line']);
        await whole('before');
        await pill.tap();
        await expect(sheet).toBeVisible();
        await sheet.getByRole('button', { name: 'Cancel', exact: true }).tap();
        await expect(sheet).toHaveCount(0);
        expect(await buttons()).toEqual(before);
        await expect(pill).toBeInViewport({ ratio: 0.99 });
        await whole('after Cancel');
        await goToChoice(page, say, true);
        await say.tap();
        await page.locator('#bk-say-input').fill('We should look at the lamp first.');
        await sheet.locator('.bk-say-done').tap();
        await expect(sheet).toHaveCount(0);
        await whole('after Done');
        const clear = page.locator(`${ROOT} .bk-story-pager .bk-say-clear`).first();
        await goToChoice(page, clear, true);
        await clear.tap();
        await expect.poll(buttons).toEqual(before);
        await whole('after Clear');
        await screenshot(page, info, `writing-buttons-sideways-${parseInt(zoom)}`);

        // A move being judged says so on the page in view, and a move that fails gives the writing buttons back.
        const held = Promise.withResolvers();
        const move = url => /\/campaigns\/[^/]+\/choose$/.test(url.pathname);
        await page.route(move, async route => {
            await held.promise;
            await route.fulfill({ status: 500, json: { error: 'busy', message: REFUSED } });
        });
        await goToChoice(page, pill, true);
        await pill.tap();
        await page.locator('#bk-free-action-input').fill('I listen at the gate.');
        await page.locator('.bk-free-action-submit').tap();
        const judging = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"] .bk-free-action-status`);
        await expect(judging).toHaveText('Weighing your move...');
        await expect(judging).toBeInViewport({ ratio: 0.99 });
        await whole('while the move is judged');
        await screenshot(page, info, `move-judged-sideways-${parseInt(zoom)}`);
        held.resolve();
        expect(await refusalShown(page)).toEqual({ whole: true, clear: true, single: true });
        await whole('after the refusal');
        await screenshot(page, info, `move-refused-sideways-${parseInt(zoom)}`);
        // The next move takes the message away as soon as it is sent.
        const again = Promise.withResolvers();
        await page.unroute(move);
        await page.route(move, async route => {
            await again.promise;
            await route.fulfill({ status: 500, json: { error: 'busy', message: REFUSED } });
        });
        await goToChoice(page, pill, true);
        await pill.tap();
        await page.locator('.bk-free-action-submit').tap();
        await expect(judging).toHaveText('Weighing your move...');
        await expect(page.locator(`${ROOT} :is(.bk-press-refused, .bk-press-failed)`)).toHaveCount(0);
        again.resolve();
        await refusalShown(page);
        await page.unroute(move);
    }
});

test('a refused move is read whole beside a notice on a small upright phone at large text', async ({ app }, info) => {
    test.setTimeout(240000);
    const page = await openTable(app, 'campaign', true);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
    await settle(page);
    const pill = page.locator(`${ROOT} .bk-story-pager .bk-act-speak-pill:not([hidden])`).first();
    await goToChoice(page, pill, true);
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    const place = await next.boundingBox();
    const move = url => /\/campaigns\/[^/]+\/choose$/.test(url.pathname);
    await page.route(move, route => route.fulfill({ status: 500, json: { error: 'busy', message: REFUSED } }));
    await pill.tap();
    await page.locator('#bk-free-action-input').fill('I listen at the gate.');
    await page.locator('.bk-free-action-submit').tap();
    await expect(page.locator('.bk-free-action-reason, .bk-press-refused').first()).toBeVisible();
    const cancel = page.locator('dialog.bk-action-sheet[open]').getByRole('button', { name: 'Cancel', exact: true });
    if (await cancel.count()) await cancel.tap();
    expect(await refusalShown(page)).toEqual({ whole: true, clear: true, single: true });
    expect(await next.boundingBox()).toEqual(place);
    await screenshot(page, info, 'move-refused-small-phone');

    // The message is shown once: the reader can turn away from it, and stays there.
    const counter = page.locator(`${ROOT} .bk-story-pager .bk-pager-counter`);
    const told = await counter.textContent();
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    await previous.tap();
    await previous.tap();
    await settle(page);
    await expect(counter).not.toHaveText(told);
    await page.setViewportSize({ width: 360, height: 639 });
    await settle(page);
    expect(parseInt(await counter.textContent()), 'a new layout does not pull the reader back').toBeLessThan(parseInt(told));
});

test('a Persona\'s initials and everyone\'s name keep clear of each other', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openKamige(page);
    await beginStory(page, 'Twelve for Supper', true);
    await closeStageCard(page, true);
    const figure = fs.readFileSync(new URL('./fixtures/bk-stage/tamsin-duarte-neutral.webp', import.meta.url)).toString('base64');
    await page.evaluate(async data => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        const api = createApi({ kind: () => 'kamige' });
        const [{ id }] = (await api.overview()).active;
        await api.uploadCampaignAsset(id, { kind: 'sprite', slot: 'cast:bryony-sallow', data, mime: 'image/webp', label: 'Bryony' });
    }, `data:image/webp;base64,${figure}`);
    await page.reload();
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
    await openKamige(page);
    await press(page, page.getByRole('button', { name: /^Continue / }).first(), true);
    await settled(page);
    await closeStageCard(page, true);
    for (const layout of ['pantheon-plaque', 'casebook-column', 'tactical-minimal', 'phantom-stage']) for (const zoom of ['100%', '125%']) {
        await page.evaluate(([id, size]) => {
            document.querySelector('#bk-root').dataset.bkLayout = id;
            document.documentElement.style.fontSize = size;
        }, [layout, zoom]);
        await settleCssTransitions(page);
        await expect.poll(() => page.locator(`${ROOT} .bk-stage`).evaluate(stage => {
            const place = slot => ['x', 'y', 's'].map(name => parseFloat(slot.style.getPropertyValue(`--bk-head-${name}`)));
            const meet = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
            const names = [...stage.querySelectorAll('.bk-stage-cast > span')].filter(node => node.getClientRects().length).map(node => node.getBoundingClientRect());
            const slots = [...stage.querySelectorAll('.bk-actor-slot:not([hidden])')];
            const boxOf = (slot, wide, tall) => {
                const [x, y, size] = place(slot);
                const { left, top } = slot.getBoundingClientRect();
                return { left: left + x - size * wide, right: left + x + size * wide, top: top + y, bottom: top + y + size * tall };
            };
            const badge = slots.filter(slot => slot.dataset.bkFit === 'initials').map(slot => boxOf(slot, 0.5, 1));
            const faces = slots.filter(slot => slot.dataset.bkFit === 'head').map(slot => boxOf(slot, 0.3, 0.85));
            const title = document.createRange();
            title.selectNodeContents(stage.querySelector('.bk-scene-title'));
            return {
                names: names.length, badge: badge.length, faces: faces.length,
                clear: !names.some(name => [...badge, ...faces].some(box => meet(name, box))) && !badge.some(box => [...faces, title.getBoundingClientRect()].some(other => meet(box, other))),
            };
        }), { message: `${layout} at ${zoom}` }).toEqual({ names: 3, badge: 1, faces: 1, clear: true });
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', layout);
        await screenshot(page, info, `initials-and-names-${layout}-${parseInt(zoom)}`);
    }
});

test('NVL Overlay on a phone shows every name, the portrait and the story apart, and every page whole', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openKamige(page);
    await beginStory(page, 'Twelve for Supper', true);
    await closeStageCard(page, true);
    await page.evaluate(() => { document.querySelector('#bk-root').dataset.bkLayout = 'nvl-overlay'; });
    // The largest text comes first, as if opened there, and again after the short screen.
    for (const [width, height, zoom] of [[393, 852, '150%'], [393, 852, '100%'], [393, 852, '125%'], [360, 640, '150%'], [393, 852, '150%'], [360, 640, '150%']]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await settleCssTransitions(page);
        await expect(page.locator(`${ROOT} .bk-stage-cast > span`).first()).toBeVisible();
        await expect.poll(() => page.locator(`${ROOT} .bk-stage`).evaluate(stage => {
            const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
            const boxes = selector => [...stage.closest('.bk-left').querySelectorAll(selector)].filter(node => node.getClientRects().length).map(node => node.getBoundingClientRect());
            const names = boxes('.bk-stage-cast > span');
            const people = boxes('.bk-actor-slot:not([hidden])');
            const story = boxes('.bk-page[data-bk-active="true"], .bk-pager-bar, .bk-reader');
            return {
                named: names.length > 0 && story.length === 3,
                nameCovered: names.some(name => [...people, ...story].some(box => over(name, box))),
                portraitOnStory: people.some(person => story.some(box => over(person, box))),
                people: people.length === (innerHeight > 700 ? 1 : 0),
                // Nothing was swiped: the round portrait, the words and the buttons are on screen as they are.
                onScreen: [...names, ...people, ...story].every(box => box.top >= stage.getBoundingClientRect().top - 1 && box.bottom <= document.querySelector('#bk-root .bk-tabs').getBoundingClientRect().top + 1),
                short: Boolean(document.querySelector('#bk-root .bk-page--full-content')),
            };
        }), { message: `${width}x${height} at ${zoom}` }).toEqual({ named: true, nameCovered: false, portraitOnStory: false, people: true, onScreen: true, short: false });
        expect(await blankButtons(page), `${width}x${height} at ${zoom}`).toEqual([]);
        await expect(page.locator(`${ROOT} .bk-reader-speed`)).toContainText('Normal');
        await screenshot(page, info, `nvl-names-${width}-${parseInt(zoom)}`);
    }
    expect((await walkPages(page)).length).toBeGreaterThan(2);
    const last = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active='true'] button:enabled`).last();
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await last.tap({ trial: true });
    await screenshot(page, info, 'nvl-small-last-page');
    await page.setViewportSize({ width: 852, height: 393 });
    await settleCssTransitions(page);
    await settle(page);
    expect(await blankButtons(page), 'sideways').toEqual([]);

    // On a short screen the portrait takes the room of the names on the pages without them.
    const figure = fs.readFileSync(new URL('./fixtures/bk-stage/viktor-novak-neutral.webp', import.meta.url)).toString('base64');
    // The Game Master may stand there instead of the Persona, so both wear the picture whose face is measured below.
    const uploads = await page.evaluate(async data => {
        const { GM_EXPRESSIONS } = await import('/scripts/boxes-and-kitties/shared/gm-face.js');
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        const api = createApi({ kind: () => 'kamige' });
        const [{ id }] = (await api.overview()).active;
        const made = [];
        for (const slot of ['pc:neutral', ...GM_EXPRESSIONS.map(face => `gm:${face}`)]) {
            made.push(JSON.stringify(await api.uploadCampaignAsset(id, { kind: 'sprite', slot, data, mime: 'image/webp', label: 'Viktor' })).match(/upl-[a-z0-9-]+/)[0]);
        }
        return made;
    }, `data:image/webp;base64,${figure}`);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.reload();
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
    await openKamige(page);
    await press(page, page.getByRole('button', { name: /^Continue / }).first(), true);
    await settled(page);
    await closeStageCard(page, true);
    await page.evaluate(() => {
        document.querySelector('#bk-root').dataset.bkLayout = 'nvl-overlay';
        document.documentElement.style.fontSize = '150%';
    });
    await settleCssTransitions(page);
    await settle(page);
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    while (await previous.isEnabled()) await previous.tap();
    await expect(page.locator(`${ROOT} .bk-stage-cast > span`).first()).toBeVisible();
    let seen = false;
    await walkPages(page, async () => {
        await settle(page);
        if (await page.locator(`${ROOT} .bk-stage-cast`).isVisible()) return;
        // Somebody without a picture speaks from an initials badge.
        if (await page.locator(`${ROOT} .bk-stage-crest`).isVisible()) return;
        seen = true;
        await expect.poll(() => page.locator(`${ROOT} .bk-left`).evaluate((left, ids) => {
            const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
            const shown = [...left.querySelectorAll('.bk-actor-slot')].filter(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible' && Number(getComputedStyle(node).opacity) > 0.99);
            const image = shown[0]?.querySelector('img');
            const picture = image?.getBoundingClientRect();
            if (shown.length !== 1 || !picture?.width) return { portraits: shown.length };
            const frame = shown[0].getBoundingClientRect();
            // Where the face is in this picture, from brow to chin, as measured on the file itself.
            const face = { left: picture.left + picture.width * 0.43, right: picture.left + picture.width * 0.57, top: picture.top + picture.height * 0.09, bottom: picture.top + picture.height * 0.185 };
            const [x, y] = [(face.left + face.right) / 2, (face.top + face.bottom) / 2];
            const inFrame = ([px, py]) => Math.hypot((px - frame.left - frame.width / 2) / (frame.width / 2), (py - frame.top - frame.height / 2) / (frame.height / 2)) <= 1.02;
            const title = document.createRange();
            title.selectNodeContents(left.querySelector('.bk-scene-title'));
            return {
                portraits: 1,
                measured: ids.some(id => image.src.includes(id)),
                round: getComputedStyle(shown[0]).borderRadius === '50%',
                wholeFace: [[face.left, y], [face.right, y], [x, face.top], [x, face.bottom]].every(inFrame),
                onTitle: [...title.getClientRects()].some(box => over(frame, box)),
                onStory: [...left.querySelectorAll('.bk-page[data-bk-active="true"], .bk-pager-bar, .bk-reader')].some(node => over(frame, node.getBoundingClientRect())),
            };
        }, uploads), { message: 'the portrait on a page without the names' }).toEqual({ portraits: 1, measured: true, round: true, wholeFace: true, onTitle: false, onStory: false });
        await screenshot(page, info, 'nvl-small-portrait');
        return false;
    });
    expect(seen, 'a page without the names was read').toBe(true);
});

test('an opened ruling is read page by page, and closing it returns to the same words', async ({ app }, info) => {
    test.setTimeout(240000);
    const page = await openTable(app, 'campaign', true);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await chooseBest(page, true);
    await waitForChoices(page);
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    const strip = page.locator(`${ROOT} .bk-ruling .bk-roll-strip`).first();
    const plain = text => text.replace(/\s+/g, '').toLowerCase();
    const toStart = async () => { while (await previous.isEnabled()) await previous.tap(); };
    const place = async () => [
        await page.locator(`${ROOT} .bk-story-pager .bk-pager-status > span`).first().innerText(),
        await page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`).innerText(),
    ];
    for (const [width, height, zoom] of [[393, 852, '100%'], [393, 852, '125%'], [852, 393, '100%'], [852, 393, '150%']]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await settleCssTransitions(page);
        await settle(page);
        await toStart();
        await expect(strip).toBeVisible();
        const parts = await strip.locator('.bk-die-line').evaluate(line => [...line.querySelectorAll('.bk-ruling-roll, .bk-effects > li')].map(node => node.textContent));
        const before = await place();
        await strip.locator('summary').tap();
        await expect(page.locator(`${ROOT} .bk-ruling .bk-roll-strip`).first()).toHaveAttribute('open', '');
        await expect.poll(async () => (await place())[0], { message: 'the pages are laid out again' }).not.toBe(before[0]);
        const read = plain((await walkPages(page, words => !words.includes('This result is final.'))).join(' '));
        expect(read).toContain(plain('This result is final.'));
        for (const part of parts) expect(read, `${width}x${height} at ${zoom}`).toContain(plain(part));
        await screenshot(page, info, `ruling-end-${width}-${parseInt(zoom)}`);
        await toStart();
        await page.locator(`${ROOT} .bk-ruling .bk-roll-sum`).first().tap();
        await expect.poll(place).toEqual(before);
    }
});

test('a line that is still sliding in never costs the stage its height', async ({ app }) => {
    test.setTimeout(180000);
    const page = await openTable(app, 'campaign', true);
    await page.setViewportSize({ width: 393, height: 852 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '100%'; });
    await settleCssTransitions(page);
    // Holds every line where its entrance starts, 12 px low, while the pages are fitted.
    await page.addStyleTag({ content: '#bk-root .bk-page .bk-bubble { translate: 0 12px; }' });
    for (const zoom of ['125%', '100%', '110%']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await settle(page);
        await expect.poll(() => page.locator(`${ROOT} .bk-page--full-content`).count(), { message: zoom }).toBe(0);
        expect(await page.locator(`${ROOT} .bk-stage`).evaluate(stage => stage.clientHeight)).toBeGreaterThan(600);
    }
});

/** Whether the fight's name and its round can be read in full, and how many rows they take. */
const fightHead = page => page.locator(`${ROOT} .bk-battle-head`).evaluate(head => {
    const plate = head.getBoundingClientRect();
    const whole = node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const words = range.getBoundingClientRect();
        return words.width > 0 && words.left >= plate.left - 1 && words.right <= plate.right + 1
            && node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 2;
    };
    const [heading, dial] = ['.bk-battle-heading', '.bk-round-dial'].map(selector => head.querySelector(selector).getBoundingClientRect());
    return { name: whole(head.querySelector('.bk-battle-title')), round: whole(head.querySelector('.bk-round-text')), rows: dial.top >= heading.bottom - 1 ? 2 : 1 };
});

for (const kind of ['kamige', 'campaign', 'battle']) {
    test(`large text fits the top bar of a phone: ${kind}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const page = await openTable(app, kind, true);
        const problems = [];
        for (const layout of LAYOUTS) {
            await page.evaluate(id => { document.querySelector('#bk-root').dataset.bkLayout = id; }, layout);
            await settleCssTransitions(page);
            await settle(page);
            await settle(page);
            if (layout === LAYOUTS[0]) await screenshot(page, info, `large-${kind}-phone`);
            problems.push(...(await outOfPlace(page)).map(problem => `${layout}: ${problem}`));
        }
        if (kind === 'campaign') {
            await page.setViewportSize({ width: 360, height: 640 });
            await settle(page);
            problems.push(...(await outOfPlace(page)).map(problem => `360x640 at 150%: ${problem}`));
            expect(await titleFirst(page), 'the title comes before the difficulty at 360x640').toBe(true);
            await page.setViewportSize({ width: 852, height: 393 });
            await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
            await settle(page);
            expect(await titleFirst(page), 'the title comes before the difficulty at 852x393').toBe(true);
            expect(await page.locator(`${ROOT} .bk-topbar-title`).evaluate(title => title.scrollWidth - title.clientWidth)).toBeLessThanOrEqual(1);
        }
        if (kind === 'battle') {
            await page.setViewportSize({ width: 360, height: 640 });
            await settle(page);
            await screenshot(page, info, 'battle-head-360-150');
            expect(await fightHead(page), 'the fight has its name at 360x640').toEqual({ name: true, round: true, rows: 2 });
        }
        await page.setViewportSize({ width: 393, height: 852 });
        for (const zoom of ['100%', '125%']) {
            await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
            await settleCssTransitions(page);
            await settle(page);
            await screenshot(page, info, `${kind}-top-bar-${parseInt(zoom)}`);
            if (kind === 'battle' && zoom === '100%') expect(await fightHead(page), 'the fight and its round share a row').toEqual({ name: true, round: true, rows: 1 });
            problems.push(...(await outOfPlace(page)).map(problem => `393x852 at ${zoom}: ${problem}`));
            if (kind === 'kamige') continue;
            const apart = await page.locator(`${ROOT} .bk-topbar`).evaluate(bar => {
                const box = selector => bar.querySelector(selector).getBoundingClientRect();
                const [title, meta, badge] = ['.bk-topbar-title', '.bk-topbar-meta', '.bk-tier-badge'].map(box);
                const shown = badge.width > 2;
                const whole = ['.bk-topbar-title', '.bk-topbar-meta'].map(selector => bar.querySelector(selector)).every(node => node.scrollWidth <= node.clientWidth + 1);
                return { title: title.width > 24, whole: !shown || whole, clear: !shown || Math.max(title.right, meta.right) <= badge.left + 1, shown, named: bar.querySelector('.bk-tier-badge').textContent !== '' };
            });
            expect(apart, `the title and the difficulty at ${zoom}`).toEqual({ title: true, whole: true, clear: true, shown: kind === 'battle' ? apart.shown : zoom === '100%', named: true });
        }
        expect(problems).toEqual([]);
    });
}

/** A standing figure on a clear ground, 400 x 600: the head takes 2% to 14% of the height. */
function standingFigure() {
    const png = new PNG({ width: 400, height: 600 });
    for (let y = 0; y < 600; y++) {
        for (let x = 0; x < 400; x++) {
            const head = Math.hypot(x - 200, y - 48) <= 36;
            const body = x >= 110 && x < 290 && y >= 84 && y < 594;
            if (head || body) png.data.set(head ? [217, 160, 102, 255] : [47, 79, 143, 255], (y * 400 + x) * 4);
        }
    }
    return PNG.sync.write(png);
}

const PERSONA = 'fight-persona.png';
// A saved sprite is framed as 'standing', the Persona's own picture as 'portrait'.
for (const kind of ['standing', 'portrait']) {
    for (const zoom of ['100%', '125%']) {
        test(`the first fight after a fresh load shows the head of the Persona's ${kind} picture on a phone at ${zoom}`, async ({ app }, info) => {
            test.setTimeout(180000);
            const figure = standingFigure();
            const portrait = kind === 'portrait';
            if (portrait) {
                const avatars = path.join(app.dataRoot, 'default-user', 'User Avatars');
                fs.mkdirSync(avatars, { recursive: true });
                fs.writeFileSync(path.join(avatars, PERSONA), figure);
            }
            const { page } = await openAccount(app, { phone: true, configureSettings: portrait ? ({ power_user: saved }) => {
                saved.personas = { ...saved.personas, [PERSONA]: 'Viktor' };
                saved.persona_descriptions = { ...saved.persona_descriptions, [PERSONA]: { description: 'Viktor is a detective.', title: '', position: 0 } };
            } : undefined });
            await openMode(page);
            await beginCampaign(page, { phone: true, beforeBegin: portrait ? async () => {
                await goToSetupStep(page, 'character', true);
                await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='${PERSONA}']`), true);
            } : null });
            await waitForChoices(page);
            const id = await page.evaluate(async sprite => {
                const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
                const api = createApi();
                const [{ id }] = (await api.overview()).active;
                if (sprite) await api.uploadCampaignAsset(id, { kind: 'sprite', slot: 'pc:neutral', data: sprite, mime: 'image/png', label: 'Standing figure', cutout: false });
                return id;
            }, portrait ? null : `data:image/png;base64,${figure.toString('base64')}`);
            await page.reload();
            await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
            await openMode(page);
            await page.locator(`${ROOT} [data-campaign-id='${id}']`).first().tap();
            await waitForChoices(page);
            await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
            const fight = page.locator(`${ROOT} .bk-encounter button.bk-plaque`);
            await goToChoicesPage(page, true);
            await goToChoice(page, fight, true);
            await fight.tap();
            const box = page.locator(`${ROOT} .bk-battle-plate .bk-actor[data-actor-id='pc'] .bk-medallion`);
            await expect(box.locator('img')).toBeVisible({ timeout: 30000 });
            const framing = () => box.evaluate(node => {
                const img = node.querySelector('img');
                const { clientWidth, clientHeight } = node;
                const { naturalWidth: width, naturalHeight: height } = img;
                const look = getComputedStyle(img);
                const seen = Math.min(height, width * clientHeight / clientWidth) / (parseFloat(look.scale) || 1);
                const top = parseFloat(look.objectPosition.split(' ')[1]) / 100 * (height - seen);
                return { framing: node.dataset.bkFraming, style: node.getAttribute('style'), box: node.offsetHeight, top: top / height, bottom: (top + seen) / height };
            });
            await expect.poll(async () => {
                const now = await framing();
                return { framing: now.framing, box: now.box, head: now.top <= 0.03 && now.bottom >= 0.14 };
            }, { message: 'the whole head is inside a picture of the usual size' }).toEqual({ framing: kind, box: 64, head: true });
            await info.attach('battle-portrait', { contentType: 'application/json', body: JSON.stringify(await framing()) });
            await box.scrollIntoViewIfNeeded();
            await screenshot(page, info, `battle-portrait-${kind}-${parseInt(zoom)}`);
        });
    }
}

/** Drags one finger up the middle of the screen. */
async function swipeUp(page, cdp) {
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y ? [{ x: 196, y, id: 1 }] : [] });
    await touch('touchStart', 600);
    for (let y = 570; y >= 330; y -= 30) await touch('touchMove', y);
    await touch('touchEnd');
    await settle(page);
}

for (const zoom of ['100%', '125%']) {
    test(`a finger reaches the next chapter from the top of the chapter end at ${zoom}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { page } = await openAccount(app, { phone: true });
        await openKamige(page);
        await beginStory(page, 'Kneading You', true);
        for (let turn = 0; turn < 60; turn++) {
            await settled(page);
            await closeStageCard(page, true);
            if (await phase(page) === 'awaiting-advance') break;
            await goToChoicesPage(page, true);
            const plain = await page.locator(`${ROOT} .bk-page--choices :is(.bk-plaque-plain, .bk-talk-chip, .bk-talk-leave, .bk-hearing)`).count();
            if (plain) await follow(page, () => playOne(page, true, turn));
            else await lastRoll(page, () => chooseBest(page, true));
        }
        expect(await phase(page)).toBe('awaiting-advance');
        await page.setViewportSize({ width: 393, height: 852 });
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await settle(page);
        expect(await outOfPlace(page), 'every button of the top bar is on the screen').toEqual([]);

        const offer = page.locator(`${ROOT} .bk-offer`).filter({ hasText: 'Learn something new' });
        await goToChoice(page, offer, true);
        await press(page, offer, true);
        const broken = await offer.locator('.bk-plaque-text').evaluate(label => {
            const words = [];
            const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
                for (const match of walker.currentNode.data.matchAll(/\S+/g)) {
                    const range = document.createRange();
                    range.setStart(walker.currentNode, match.index);
                    range.setEnd(walker.currentNode, match.index + match[0].length);
                    if (new Set([...range.getClientRects()].map(line => Math.round(line.top))).size > 1) words.push(match[0]);
                }
            }
            return words;
        });
        expect(broken, 'no word is split over two lines').toEqual([]);

        const advance = page.locator(`${ROOT} .bk-advance-go`);
        await goToChoice(page, advance, true);
        await advance.evaluate(button => {
            for (let node = button.parentElement; node; node = node.parentElement) node.scrollTop = 0;
        });
        await settle(page);
        await screenshot(page, info, `chapter-end-top-${parseInt(zoom)}`);
        const reach = () => advance.evaluate(button => {
            const { left, right, top, bottom } = button.getBoundingClientRect();
            const [x, y] = [(left + right) / 2, (top + bottom) / 2];
            const free = button.contains(document.elementFromPoint(x, y));
            const lane = button.closest('.bk-scroll').getBoundingClientRect();
            return { x, y, ready: free && top >= lane.top - 1 && bottom <= lane.bottom + 1 && left >= 0 && right <= innerWidth };
        });
        const cdp = await page.context().newCDPSession(page);
        for (let swipes = 0; swipes < 8 && !(await reach()).ready; swipes++) await swipeUp(page, cdp);
        await expect.poll(async () => (await reach()).ready, { message: 'the button is whole and nothing lies over it' }).toBe(true);
        await screenshot(page, info, `chapter-end-button-${parseInt(zoom)}`);
        const { x, y } = await reach();
        await page.touchscreen.tap(x, y);
        await expect(page.locator(`${ROOT} .bk-act-break`)).toHaveCount(0, { timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-topbar-meta`)).toContainText('Chapter 2');
    });
}

test('a Storyteller notice keeps its ordinary place until the choices need the room', async ({ app }, info) => {
    test.setTimeout(180000);
    const page = await openTable(app, 'campaign', true);
    const notice = page.locator(`${ROOT} .bk-manuscript > .bk-table-notice`);
    for (const [width, height, font, tight] of [
        [393, 852, '16px', false], [360, 640, '24px', true], [852, 393, '16px', null], [852, 393, '17.6px', null],
        [852, 393, '20px', null], [852, 393, '24px', true], [393, 852, '16px', false],
    ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(size => { document.documentElement.style.fontSize = size; }, font);
        await settleCssTransitions(page);
        await goToChoicesPage(page, true);
        await expect(notice.locator('.bk-storyteller-notice')).toBeVisible();
        if (tight !== null) await expect.poll(() => notice.evaluate(node => 'bkTight' in node.dataset), { message: `${width}x${height}` }).toBe(tight);
        if (tight === false) expect(await notice.evaluate(node => getComputedStyle(node).position)).toBe('static');
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active='true']`)).not.toHaveClass(/bk-page--full-content/);
        for (const name of ['Storyteller model', 'Connections']) {
            const control = notice.getByRole('button', { name, exact: true });
            await expect(control, JSON.stringify(await meetings(page))).toBeInViewport({ ratio: 0.99 });
            await control.tap({ trial: true });
        }
        await expect.poll(async () => (await covered(page)).problems, { message: `${width}x${height} at ${font}` }).toEqual([]);
        expect((await covered(page)).faces, 'somebody stands on the stage').toBeGreaterThan(0);
        await screenshot(page, info, `storyteller-notice-${width}-${parseInt(font)}`);
        const more = notice.getByRole('button', { name: 'Read the whole notice', exact: true });
        if (!await more.isVisible()) continue;
        const words = notice.locator('.bk-storyteller-notice-text');
        const hidden = () => words.evaluate(node => node.scrollHeight - node.clientHeight);
        await more.tap();
        await expect(more).toHaveAttribute('aria-expanded', 'true');
        await expect.poll(hidden).toBeLessThanOrEqual(1);
        await expect(words).toBeInViewport({ ratio: 0.99 });
        for (const name of ['Storyteller model', 'Connections']) await notice.getByRole('button', { name, exact: true }).tap({ trial: true });
        expect(await notice.evaluate(node => {
            const tabs = node.closest('.bk-table-view').querySelector('.bk-tabs').getBoundingClientRect().top;
            const inside = box => box.height > 0 && box.top >= 0 && box.bottom <= tabs + 1 && box.left >= 0 && box.right <= window.innerWidth;
            const buttons = [...node.querySelectorAll('.bk-storyteller-notice-actions > *')].map(button => button.getBoundingClientRect());
            return inside(node.querySelector('.bk-storyteller-notice-text').getBoundingClientRect())
                && buttons.every(box => inside(box) && box.width >= 43.5 && box.height >= 43.5);
        }), `the opened notice lies above the tabs at ${width}x${height}, ${font}`).toBe(true);
        await screenshot(page, info, `storyteller-notice-open-${width}-${parseInt(font)}`);
        await more.tap();
        await expect(more).toHaveAttribute('aria-expanded', 'false');
    }
});

for (const layouts of [LAYOUTS.slice(0, 3), LAYOUTS.slice(3, 6), LAYOUTS.slice(6)]) {
    test(`long choices keep every word and stay tappable after changing text or space: ${layouts.join(', ')}`, async ({ app }) => {
        test.setTimeout(270000);
        const page = await openTable(app, 'campaign', true);
        const choices = `${ROOT} .bk-story-pager .bk-page--choices`;
        const active = page.locator(`${choices}[data-bk-active="true"]`);
        const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
        const jump = page.locator(`${ROOT} .bk-story-pager .bk-to-choices-btn`);
        const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
        const plan = 'Ask the keeper what she saw after the last bell, compare her story with the marks on the window, and read the notebook without letting the others know which names you recognise. If the back steps are still wet, follow the marks down to the landing, get a good look at the boat that left them, and come back inside before anyone starts counting who has gone. Leave the book where she will find it and put the key back in the drawer so she can still lock up.';
        // The live stream would send the saved choices again.
        await page.route(url => /\/campaigns\/[^/]+\/stream$/.test(url.pathname), route => route.abort());
        await page.route(url => /\/campaigns\/[^/]+$/.test(url.pathname), async route => {
            if (route.request().method() !== 'GET') return route.fallback();
            const response = await route.fetch();
            const json = await response.json();
            const first = json.state?.choices?.offered?.[0];
            if (first) first.text = `${first.text} ${plan}`;
            await route.fulfill({ response, json });
        });
        await page.reload();
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
        await openMode(page);
        await press(page, page.getByRole('button', { name: /^Continue / }).first(), true);
        await waitForChoices(page);
        // A wide page shows every caption whole, before any of them is split.
        await page.setViewportSize({ width: 1280, height: 900 });
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-device', 'desktop');
        await expect(page.locator(`${ROOT} .bk-table-view`)).not.toHaveAttribute('data-bk-small-pages');
        await goToChoicesPage(page, true);
        const captions = page.locator(`${choices} .bk-plaque-text`);
        const expected = (await captions.allTextContents()).map(text => text.trim()).join(' ');
        expect(expected).toContain(plan);
        const uncut = await captions.count();
        const firstChoices = async () => {
            while (await active.count()) {
                await expect(previous).toBeEnabled();
                await previous.tap();
            }
            await jump.tap();
        };
        for (const layout of layouts) {
            await page.evaluate(id => { document.querySelector('#bk-root').dataset.bkLayout = id; }, layout);
            for (const [width, height, font] of [[393, 852, '18px'], [360, 640, '24px'], [852, 393, '20px']]) {
                await page.setViewportSize({ width, height });
                await page.evaluate(size => { document.documentElement.style.fontSize = size; }, font);
                await settleCssTransitions(page);
                await expect.poll(async () => await page.locator(choices).count(), { message: layout }).toBeGreaterThan(1);
                await expect.poll(async () => (await captions.allTextContents()).map(text => text.trim()).join(' ')).toBe(expected);
                if (height === 393) expect(await captions.count(), `${layout}: the long choice is split`).toBeGreaterThan(uncut);
                await firstChoices();
                let read = 0;
                let actions = 0;
                while (await active.count()) {
                    await expect(active).not.toHaveClass(/bk-page--full-content/);
                    await expect.poll(() => active.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
                    for (const action of await active.locator('button[data-choice-id]:enabled').all()) {
                        await action.tap({ trial: true });
                        await action.focus();
                        await expect(action).toBeFocused();
                        await expect(action).toBeInViewport({ ratio: 0.99 });
                        expect(await action.evaluate(button => button.getBoundingClientRect().bottom - button.closest('.bk-page').getBoundingClientRect().bottom), `${layout} at ${width}x${height}: the lower border is on the page`).toBeLessThanOrEqual(0.5);
                        actions++;
                    }
                    read++;
                    if (!await next.isEnabled()) break;
                    await next.tap();
                }
                expect(read).toBe(await page.locator(choices).count());
                expect(actions).toBeGreaterThan(0);
            }
        }
    });
}
