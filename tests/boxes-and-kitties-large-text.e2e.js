/* global document, getComputedStyle, innerHeight, innerWidth, KeyboardEvent, NodeFilter, window */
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
                    problems.push(...[...await outOfPlace(page), ...await outOfReach(page)].map(problem => `${pages}, ${width}x${height}, ${layout}: ${problem}`));
                }
            }
        }
        expect(problems).toEqual([]);
    });
}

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
        if (kind === 'battle') {
            await page.setViewportSize({ width: 393, height: 852 });
            for (const zoom of ['100%', '125%']) {
                await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
                await settleCssTransitions(page);
                await settle(page);
                const apart = await page.locator(`${ROOT} .bk-topbar`).evaluate(bar => {
                    const box = selector => bar.querySelector(selector).getBoundingClientRect();
                    const [title, meta, badge] = ['.bk-topbar-title', '.bk-topbar-meta', '.bk-tier-badge'].map(box);
                    return { title: title.width > 24, clear: Math.max(title.right, meta.right) <= badge.left + 1, badge: badge.width > 0 };
                });
                await screenshot(page, info, `battle-top-bar-${zoom.slice(0, -1)}`);
                expect(apart, `the title and the difficulty at ${zoom}`).toEqual({ title: true, clear: true, badge: true });
            }
        }
        expect(problems).toEqual([]);
    });
}

for (const zoom of ['100%', '125%']) {
    test(`the first fight after a fresh load shows the Persona's head on a phone at ${zoom}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone: true });
        await openMode(page);
        await beginCampaign(page, { phone: true });
        await waitForChoices(page);
        const id = await page.evaluate(async () => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const [{ id }] = (await api.overview()).active;
            // A standing figure on a clear ground: the head takes 2% to 14% of the height.
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [400, 600];
            const draw = canvas.getContext('2d');
            draw.fillStyle = '#d9a066';
            draw.beginPath();
            draw.arc(200, 48, 36, 0, 2 * Math.PI);
            draw.fill();
            draw.fillStyle = '#2f4f8f';
            draw.fillRect(110, 84, 180, 510);
            await api.uploadCampaignAsset(id, { kind: 'sprite', slot: 'pc:neutral', data: canvas.toDataURL('image/png'), mime: 'image/png', label: 'Standing figure', cutout: false });
            return id;
        });
        await page.reload();
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
        await openMode(page);
        await page.locator(`${ROOT} [data-campaign-id='${id}']`).first().tap();
        await waitForChoices(page);
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await goToChoicesPage(page, true);
        await page.locator(`${ROOT} .bk-encounter .bk-plaque`).tap();
        const box = page.locator(`${ROOT} .bk-battle-plate .bk-actor[data-actor-id='pc'] .bk-medallion`);
        await expect(box.locator('img')).toBeVisible({ timeout: 30000 });
        const framing = () => box.evaluate(node => {
            const img = node.querySelector('img');
            const { clientWidth, clientHeight } = node;
            const { naturalWidth: width, naturalHeight: height } = img;
            const look = getComputedStyle(img);
            const seen = Math.min(height, width * clientHeight / clientWidth) / (parseFloat(look.scale) || 1);
            const top = parseFloat(look.objectPosition.split(' ')[1]) / 100 * (height - seen);
            return { framing: node.dataset.bkFraming, style: node.getAttribute('style'), top: top / height, bottom: (top + seen) / height };
        });
        await expect.poll(async () => {
            const { top, bottom } = await framing();
            return top <= 0.03 && bottom >= 0.14;
        }, { message: 'the whole head is inside the picture' }).toBe(true);
        await info.attach('battle-portrait', { contentType: 'application/json', body: JSON.stringify(await framing()) });
        await box.scrollIntoViewIfNeeded();
        await screenshot(page, info, `battle-portrait-${parseInt(zoom)}`);
    });
}

for (const layouts of [LAYOUTS.slice(0, 3), LAYOUTS.slice(3, 6), LAYOUTS.slice(6)]) {
    test(`long choices keep every word and stay tappable after changing text or space: ${layouts.join(', ')}`, async ({ app }) => {
        test.setTimeout(270000);
        const page = await openTable(app, 'campaign', true);
        const choices = `${ROOT} .bk-story-pager .bk-page--choices`;
        const active = page.locator(`${choices}[data-bk-active="true"]`);
        const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
        const jump = page.locator(`${ROOT} .bk-story-pager .bk-to-choices-btn`);
        const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
        // Start with a wide page so the fixture extends the original button, not a continuation.
        await page.setViewportSize({ width: 1280, height: 900 });
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-device', 'desktop');
        await expect(page.locator(`${ROOT} .bk-table-view`)).not.toHaveAttribute('data-bk-small-pages');
        await goToChoicesPage(page, true);
        const captions = page.locator(`${choices} .bk-plaque-text`);
        const expected = await captions.evaluateAll(labels => {
            const plan = 'Ask the keeper what she saw after the last bell, compare her story with the marks on the window, and read the notebook without letting the others know which names you recognise. If the back steps are still wet, follow the marks down to the landing, get a good look at the boat that left them, and come back inside before anyone starts counting who has gone. Leave the book where she will find it and put the key back in the drawer so she can still lock up.';
            const first = labels.find(label => label.closest('button[data-choice-id]'));
            first.textContent = `${first.textContent} ${plan}`;
            return labels.map(label => label.textContent.trim()).join(' ');
        });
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
