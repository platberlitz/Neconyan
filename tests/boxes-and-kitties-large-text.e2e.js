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
        const fight = page.locator(`${ROOT} .bk-encounter .bk-plaque`);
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
        }
        await page.setViewportSize({ width: 393, height: 852 });
        for (const zoom of ['100%', '125%']) {
            await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
            await settleCssTransitions(page);
            await settle(page);
            await screenshot(page, info, `${kind}-top-bar-${parseInt(zoom)}`);
            problems.push(...(await outOfPlace(page)).map(problem => `393x852 at ${zoom}: ${problem}`));
            if (kind !== 'battle') continue;
            const apart = await page.locator(`${ROOT} .bk-topbar`).evaluate(bar => {
                const box = selector => bar.querySelector(selector).getBoundingClientRect();
                const [title, meta, badge] = ['.bk-topbar-title', '.bk-topbar-meta', '.bk-tier-badge'].map(box);
                return { title: title.width > 24, clear: Math.max(title.right, meta.right) <= badge.left + 1, badge: badge.width > 0 };
            });
            expect(apart, `the title and the difficulty at ${zoom}`).toEqual({ title: true, clear: true, badge: true });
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
            const fight = page.locator(`${ROOT} .bk-encounter .bk-plaque`);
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
    for (const [width, height, font, tight] of [[393, 852, '16px', false], [360, 640, '24px', true], [852, 393, '16px', null], [393, 852, '16px', false]]) {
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
            await expect(control).toBeInViewport({ ratio: 0.99 });
            await control.tap({ trial: true });
        }
        await screenshot(page, info, `storyteller-notice-${width}-${parseInt(font)}`);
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
