/* global document, getComputedStyle, innerWidth, window */
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoice, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

// A phone story read from its first page to its last with Next alone: the same rules hold on every page.

const VIEWS = [[360, 640, '150%'], [852, 393, '150%'], [393, 852, '100%'], [393, 852, '125%'], [393, 852, '150%']];
const LAYOUTS = ['classic-adv', 'phantom-stage', 'nvl-overlay', 'cinema-dock', 'casebook-column', 'pantheon-plaque', 'standing-stage', 'storybook-folio', 'tactical-minimal'];
const TOLD = 'The rain has not let up. Somewhere behind the wall a door closes, slowly, and nobody in the room admits to hearing it.';
const SAID = 'You took your time. I counted every minute of it on that clock, and the clock has been stopped since the spring, so you may imagine how long it felt to me.';
const ASKED = 'Did you bring the lamp, or are we to stand about in the dark until the morning comes?';

const plain = text => text.replace(/["'\u2018\u2019\u201C\u201D]/g, '').replace(/\s+/g, ' ').trim();

/** What is wrong on the open page, measured before anything is scrolled. */
const readPage = page => page.evaluate(() => {
    const root = document.querySelector('#bk-root');
    const table = root.querySelector('.bk-table-view');
    const slide = root.querySelector('.bk-story-pager .bk-page[data-bk-active="true"]');
    const problems = [];
    const lines = node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()].filter(box => box.width > 1 && box.height > 1);
    };
    const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const seen = node => node && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';

    if (slide.scrollHeight > slide.clientHeight + 1) problems.push(`${slide.scrollHeight - slide.clientHeight} px do not fit the page`);
    if (table.querySelector('.bk-scroll').scrollTop) problems.push('the table is scrolled');
    const lane = slide.parentElement.getBoundingClientRect();
    for (const node of slide.querySelectorAll('.bk-bubble-text, .bk-plaque-text, button')) {
        if (!seen(node)) continue;
        const boxes = node.matches('button') ? [node.getBoundingClientRect()] : lines(node);
        if (!node.textContent.trim() && !node.getAttribute('aria-label')) problems.push('a page of speech without words');
        if (boxes.some(box => box.top < lane.top - 2 || box.bottom > lane.bottom + 2 || box.left < -1 || box.right > innerWidth + 1)) problems.push(`cut: ${node.textContent.trim().slice(0, 40)}`);
    }
    for (const bubble of slide.querySelectorAll('.bk-bubble')) {
        if (!lines(bubble.querySelector('.bk-bubble-text') ?? bubble).length) problems.push('a page of speech without words');
    }

    if (![slide, ...slide.querySelectorAll('*')].some(node => seen(node) && [...node.childNodes].some(child => child.nodeType === 3 && child.data.trim()))) problems.push('an empty page');
    const tabs = table.querySelector('.bk-tabs').getBoundingClientRect();
    const place = ['prev', 'next'].map(name => {
        const box = table.querySelector(`.bk-story-pager .bk-pager-${name}`).getBoundingClientRect();
        if (!box.width || box.bottom > tabs.top + 1 || box.left < 0 || box.right > innerWidth) problems.push(`${name} is off the screen`);
        return [box.left, box.top].map(Math.round);
    });

    const faces = [...root.querySelectorAll('.bk-stage .bk-actor-slot')].filter(slot => seen(slot) && Number(getComputedStyle(slot).opacity) > 0.9 && slot.querySelector('img')?.naturalWidth && !slot.dataset.bkInitials).map(slot => {
        if (slot.dataset.bkRole === 'player') {
            // Brow to mouth, as measured on the uploaded picture itself.
            const box = slot.querySelector('img').getBoundingClientRect();
            return { left: box.left + box.width * 0.44, right: box.left + box.width * 0.56, top: box.top + box.height * 0.09, bottom: box.top + box.height * 0.165 };
        }
        const box = slot.getBoundingClientRect();
        const [x, y, size] = ['x', 'y', 's'].map(name => parseFloat(slot.style.getPropertyValue(`--bk-head-${name}`)));
        return { left: box.left + x - size * 0.25, right: box.left + x + size * 0.25, top: box.top + y + size * 0.15, bottom: box.top + y + size * 0.65 };
    });
    const title = root.querySelector('.bk-scene-title');
    const spot = root.querySelector('.bk-scene-location');
    const heading = [title, spot].filter(seen).flatMap(lines);
    const notice = [...root.querySelectorAll('.bk-table-notice .bk-storyteller-notice')].filter(seen).map(node => node.getBoundingClientRect());
    const names = [...root.querySelectorAll('.bk-stage-cast > span')].filter(seen).flatMap(lines);
    if (notice.some(box => faces.some(face => over(box, face)))) problems.push('the notice covers a face');
    if (notice.some(box => heading.some(line => over(box, line)))) problems.push('the notice covers the place title');
    if (names.some(box => faces.some(face => over(box, face)))) problems.push('a name covers a face');
    if (names.some(box => heading.some(line => over(box, line)))) problems.push('a name covers the place title');
    return {
        problems, place, faces: faces.length, kind: slide.dataset.bkPageKind,
        index: Number(slide.dataset.bkPageIndex), counter: root.querySelector('.bk-story-pager .bk-pager-counter').textContent,
        words: [...slide.querySelectorAll('.bk-bubble:not([data-bk-context]) .bk-bubble-text')].map(node => node.innerText).join(' '),
    };
});

/** Reads every page with Next alone and returns the story words in the order they were met. */
async function walk(page, view, faces) {
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    await expect(async () => {
        if (await previous.isEnabled()) await previous.tap();
        await expect(previous).toBeDisabled({ timeout: 200 });
    }).toPass({ timeout: 60000 });
    const words = [];
    let place;
    for (let index = 0; index < 90; index++) {
        await settle(page);
        let read;
        await expect.poll(async () => {
            read = await readPage(page);
            return { index: read.index, problems: read.problems };
        }, { message: `${view}, page ${index + 1}` }).toEqual({ index, problems: [] });
        place ??= read.place;
        for (const [button, [x, y]] of read.place.entries()) {
            expect(Math.abs(x - place[button][0]) <= 1 && Math.abs(y - place[button][1]) <= 1, `${view}, ${read.counter}: ${button ? 'Next' : 'Previous'} stays in its place`).toBe(true);
        }
        faces.count += read.faces;
        words.push(read.words);
        if (!await next.isEnabled()) return plain(words.join(' '));
        await next.tap();
    }
    throw new Error(`${view}: the last page was not reached`);
}

/** Opens a story with one finished turn, told by somebody with an expression, directly on the smallest screen. */
async function openTurn(app, kind, noticed) {
    const { page } = await openAccount(app, { phone: true });
    const open = kind === 'kamige' ? () => openKamige(page) : () => openMode(page);
    await open();
    if (kind === 'kamige') {
        await beginStory(page, 'Twelve for Supper', true);
        await closeStageCard(page, true);
    } else {
        await beginCampaign(page, { phone: true });
        await waitForChoices(page);
    }
    const pill = page.locator(`${ROOT} .bk-story-pager .bk-act-speak-pill:not([hidden])`).first();
    await goToChoice(page, pill, true);
    await pill.tap();
    await page.locator('#bk-free-action-input').fill('I wipe the rain from the glass and look for anyone moving inside.');
    const meta = page.locator(`${ROOT} .bk-topbar-meta`);
    const turn = Number((await meta.textContent()).match(/Turn (\d+)/)[1]);
    await page.locator('.bk-free-action-submit').tap();
    const table = page.locator(`${ROOT} .bk-table-view`);
    await expect(meta).toContainText(`Turn ${turn + 1}`, { timeout: 60000 });
    await expect(table).toHaveAttribute('data-bk-phase', 'awaiting-choice', { timeout: 60000 });

    const figure = fs.readFileSync(new URL('./fixtures/bk-stage/viktor-novak-neutral.webp', import.meta.url)).toString('base64');
    await page.evaluate(async ({ data, kind }) => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        const api = createApi({ kind: () => (kind === 'kamige' ? kind : '') });
        const [{ id }] = (await api.overview()).active;
        await api.uploadCampaignAsset(id, { kind: 'sprite', slot: 'pc:neutral', data, mime: 'image/webp', label: 'Viktor' });
    }, { data: `data:image/webp;base64,${figure}`, kind });

    // The finished turn is told by somebody with an expression, and its notice is kept or left out.
    await page.route(url => /\/campaigns\/[^/]+$/.test(url.pathname), async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch();
        const json = await response.json();
        const turn = json.state?.turns?.at(-1);
        if (turn) {
            const speaker = kind === 'kamige' ? 'kit-arkwright' : 'vicar-ambrose';
            if (kind !== 'kamige') (json.state.npcs ??= []).push({ id: speaker, name: 'Ambrose Bellamy', role: 'Vicar of Fenwick' });
            turn.lines = [
                { tag: 'narrate', text: TOLD },
                { tag: 'say', speaker, expression: 'wince', text: SAID },
                { tag: 'say', speaker, text: ASKED },
            ];
        }
        if (!noticed && json.storyteller) json.storyteller.notice = null;
        await route.fulfill({ response, json });
    });
    // The live stream would send the turn as it was saved.
    await page.route(url => /\/campaigns\/[^/]+\/stream$/.test(url.pathname), route => route.abort());
    const [[width, height, zoom]] = VIEWS;
    await page.setViewportSize({ width, height });
    await page.reload();
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await open();
    await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
    await press(page, page.getByRole('button', { name: /^Continue / }).first(), true);
    await settled(page);
    await closeStageCard(page, true);
    const cards = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice`);
    if (noticed) await expect(cards).toHaveCount(1);
    else await expect(cards).toHaveCount(0);

    const show = async (w, h, text, layout = kind === 'kamige' ? 'classic-adv' : 'phantom-stage') => {
        await page.setViewportSize({ width: w, height: h });
        await page.evaluate(([value, id]) => {
            document.documentElement.style.fontSize = value;
            document.querySelector('#bk-root').dataset.bkLayout = id;
        }, [text, layout]);
        await settleCssTransitions(page);
        await settle(page);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', layout);
    };
    return { page, show };
}

for (const kind of ['kamige', 'campaign']) for (const noticed of [true, false]) {
    test(`every page of a phone story is whole and clear with Next alone: ${kind}, ${noticed ? 'with the connection notice' : 'without a notice'}`, async ({ app }, info) => {
        test.setTimeout(600000);
        const { page, show } = await openTurn(app, kind, noticed);
        const told = plain([TOLD, SAID, ASKED].join(' '));
        const faces = { count: 0 };
        for (const [w, h, text] of VIEWS) {
            await show(w, h, text);
            expect(await walk(page, `${w}x${h} at ${text}`, faces)).toContain(told);
            await screenshot(page, info, `walk-${kind}-${noticed ? 'notice' : 'plain'}-${w}x${h}-${parseInt(text)}`);
        }
        expect(faces.count, 'faces were on the stage to be measured').toBeGreaterThan(0);

        // Talking to somebody changes the choices; the same rules hold.
        await show(360, 640, '150%');
        const chip = page.locator(`${ROOT} .bk-story-pager .bk-talk-chip:not([disabled])`).first();
        await goToChoice(page, chip, true);
        await chip.tap();
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-talk-line`).first()).toBeAttached({ timeout: 30000 });
        await walk(page, 'Talk at 360x640 and 150%', faces);
        await screenshot(page, info, `walk-${kind}-${noticed ? 'notice' : 'plain'}-talk`);
    });
}

for (const kind of ['kamige', 'campaign']) for (const layouts of [LAYOUTS.slice(0, 5), LAYOUTS.slice(5)]) {
    test(`a small phone with large text and a notice shows every page whole: ${kind}, ${layouts.join(', ')}`, async ({ app }, info) => {
        test.setTimeout(600000);
        const { page, show } = await openTurn(app, kind, true);
        const told = plain([TOLD, SAID, ASKED].join(' '));
        for (const layout of layouts) {
            await show(360, 640, '150%', layout);
            expect(await walk(page, layout, { count: 0 })).toContain(told);
            await screenshot(page, info, `walk-${kind}-${layout}`);
        }
    });
}
