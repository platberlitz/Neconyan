/* global document, getComputedStyle, innerHeight, innerWidth, matchMedia, NodeFilter, requestAnimationFrame, window */
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoice, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

// A phone story read from its first page to its last with Next alone: the same rules hold on every page.

const VIEWS = [[360, 640, '150%'], [852, 393, '150%'], [852, 393, '125%'], [393, 852, '100%'], [393, 852, '125%'], [393, 852, '150%']];
// Long words beside the odds, and more words than one small page holds.
const CHOICES = ['Cross the bog by the old peat-cutters\' marker stones', 'Ride hard down the steep gully towards the old drovers\' road'];
// Dealt by hand, so that the tallest cards never depend on the turn the fixture happens to save.
const FIGHT = {
    id: 'walk-fight', kind: 'encounter', encounterId: 'enc-first-blood', frame: 'fight', risk: 'high',
    text: 'A hill troll and two goblin raiders in the regent\'s pay burst out of the heather to take the crown.',
    skill: null, band: null, stakes: [], reward: [], target: null, chance: null, modifiers: [],
};
const CARD = {
    kind: 'act', risk: 'medium', skill: 'survival', band: 'standard', stakes: ['harm'], reward: ['info'], target: 42, chance: 42, modifiers: [],
    npc: null, item: null, source: null,
};
const REROLL = 'Reroll choices (1 left this turn)';
const LAYOUTS = ['classic-adv', 'phantom-stage', 'nvl-overlay', 'cinema-dock', 'casebook-column', 'pantheon-plaque', 'standing-stage', 'storybook-folio', 'tactical-minimal'];
// The compact desktop correction for NVL Overlay, bounded away from normal desktops, phones and the short landscape touch layout.
const COMPACT_NVL = '(width > 768px) and (width <= 900px) and (min-height: 541px) and (max-height: 700px)';
const TOLD = 'The rain has not let up. Somewhere behind the wall a door closes, slowly, and nobody in the room admits to hearing it.';
const SAID = 'You took your time. I counted every minute of it on that clock, and the clock has been stopped since the spring, so you may imagine how long it felt to me.';
// Long enough for a page count of two figures, which takes more room beside the speaker's name.
const MORE = 'I saw the van as well. It was white, it had no plates, and it stood by the pump with its lights off for the whole of supper. The man inside never looked up, not even when the bell rang, and that is what I keep thinking about.';
const ASKED = 'Did you bring the lamp, or are we to stand about in the dark until the morning comes?';

const plain = text => text.replace(/["'\u2018\u2019\u201C\u201D]/g, '').replace(/\s+/g, ' ').trim();

/** A notice beside the scene is reached where it is drawn, never behind the header. */
const noticeReachable = page => page.evaluate(() => {
    const card = document.querySelector('#bk-root .bk-table-notice .bk-storyteller-notice');
    if (!card || !card.getClientRects().length) return 'no notice shown';
    const box = card.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (x < 0 || y < 0 || y >= innerHeight || x >= innerWidth) return `the notice is off the screen at ${[box.left, box.top, box.right, box.bottom].map(Math.round)}`;
    const hit = document.elementFromPoint(x, y);
    return card.contains(hit) ? '' : `the notice is covered at its centre by ${hit?.className}`;
});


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

    if (slide.scrollHeight > slide.clientHeight + 1) {
        const track = slide.parentElement;
        const card = slide.querySelector('.bk-plaque');
        const notice = table.querySelector('.bk-table-notice .bk-storyteller-notice');
        problems.push(`${slide.scrollHeight - slide.clientHeight} px do not fit ${slide.className}: ${slide.scrollHeight}/${slide.clientHeight}, track ${track.clientHeight}, notice ${notice?.offsetHeight ?? 0}, ${card?.tagName ?? 'no card'} ${card?.offsetHeight ?? 0}px (${card?.textContent.trim().slice(0, 60) ?? ''})`);
    }
    if (table.querySelector('.bk-scroll').scrollTop) problems.push('the table is scrolled');
    if (Math.abs(slide.getBoundingClientRect().left - slide.parentElement.getBoundingClientRect().left) > 1) problems.push('the page stands beside its place');
    const lane = slide.parentElement.getBoundingClientRect();
    for (const node of slide.querySelectorAll('.bk-bubble-text, .bk-plaque-text, .bk-plaque .bk-odds-exact, .bk-plaque .bk-stakes, button')) {
        if (!seen(node)) continue;
        const boxes = node.matches('button') ? [node.getBoundingClientRect()] : lines(node);
        if (!node.textContent.trim() && !node.getAttribute('aria-label')) problems.push('a page of speech without words');
        if (boxes.some(box => box.top < lane.top - 2 || box.bottom > lane.bottom + 2 || box.left < -1 || box.right > innerWidth + 1)) problems.push(`cut: ${node.textContent.trim().slice(0, 40)}`);
    }
    for (const name of slide.querySelectorAll('.bk-bubble-name')) {
        if (seen(name) && name.scrollWidth > name.clientWidth) problems.push(`the name ${name.textContent} is cut`);
    }
    for (const bubble of slide.querySelectorAll('.bk-bubble')) {
        if (!lines(bubble.querySelector('.bk-bubble-text') ?? bubble).length) problems.push('a page of speech without words');
    }

    for (const label of slide.querySelectorAll('.bk-plaque .bk-plaque-text')) {
        const card = label.closest('.bk-plaque');
        const style = getComputedStyle(card);
        const seal = card.querySelector('.bk-seal');
        const line = card.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (seal && seen(seal) ? seal.offsetWidth + (parseFloat(style.columnGap) || 0) : 0);
        const texts = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
            // A word may break after its own hyphen, and nowhere else while a line of its own would hold it.
            for (const { 0: word, index } of texts.currentNode.data.matchAll(/[^\s-]+-?/g)) {
                const range = document.createRange();
                range.setStart(texts.currentNode, index);
                range.setEnd(texts.currentNode, index + word.length);
                const parts = [...range.getClientRects()].filter(box => box.width > 0);
                const broken = parts.some(box => Math.abs(box.top - parts[0].top) > 2);
                if (broken && parts.reduce((sum, box) => sum + box.width, 0) <= line) problems.push(`the word ${word} is broken`);
            }
        }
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
    // Some title cards are tilted. The title and the names on one card are compared as that card has them, before the tilt.
    const card = title?.closest('.bk-stage-plate');
    const level = card && [...root.querySelectorAll('.bk-stage-cast > span')].every(node => card.contains(node));
    const flat = (() => {
        if (!level) return null;
        const { transform, transition } = card.style;
        card.style.transition = 'none';
        card.style.transform = 'none';
        const read = { heading: [title, spot].filter(seen).flatMap(lines), names: [...card.querySelectorAll('.bk-stage-cast > span')].filter(seen).flatMap(lines) };
        card.style.transform = transform;
        void card.offsetWidth;
        card.style.transition = transition;
        return read;
    })();
    const notice = [...root.querySelectorAll('.bk-table-notice .bk-storyteller-notice')].filter(seen).map(node => node.getBoundingClientRect());
    const names = [...root.querySelectorAll('.bk-stage-cast > span')].filter(seen).flatMap(lines);
    if (root.dataset.bkKind === 'kamige' && window.innerHeight <= 700 && innerWidth < window.innerHeight
        && root.querySelector('.bk-table-notice[data-bk-tight] .bk-storyteller-notice:not([data-bk-open])')) {
        const stage = root.querySelector('.bk-stage').getBoundingClientRect();
        if ([...heading, ...names].some(box => box.top < stage.top - 1 || box.bottom > stage.bottom + 1)) problems.push('the stage cuts off the title or names');
        if (notice.some(box => names.some(name => over(box, name)))) problems.push('the notice covers a name');
    }
    if (notice.some(box => faces.some(face => over(box, face)))) problems.push('the notice covers a face');
    if (root.dataset.bkKind === 'kamige' && root.dataset.bkLayout === 'classic-adv'
        && innerWidth <= 768 && window.innerHeight <= 700 && innerWidth < window.innerHeight
        && root.querySelector('.bk-left').clientWidth <= 18 * parseFloat(getComputedStyle(document.documentElement).fontSize)) {
        const strip = slide.querySelector(':scope > .bk-page-inner > .bk-ruling:only-child > .bk-roll-strip:only-child:not([open])');
        if (strip && faces.some(face => over(strip.getBoundingClientRect(), face))) problems.push('the ruling covers a face');
    }
    // The party's tiles and the Game Master's round portrait, less the last edge below the chin.
    const small = window.innerHeight > 540 ? [] : [...root.querySelectorAll('.bk-stage .bk-pip-portrait, .bk-stage .bk-crest:has(> [data-bk-portrait="true"])')]
        .filter(node => seen(node) && getComputedStyle(node).opacity !== '0').map(node => node.getBoundingClientRect())
        .map(box => ({ left: box.left, right: box.right, top: box.top, bottom: box.bottom - box.height * 0.15 }));
    if (notice.some(box => small.some(portrait => over(box, portrait)))) problems.push('the notice covers a small portrait');
    if (root.dataset.bkLayout === 'casebook-column' && window.innerHeight <= 700 && innerWidth < window.innerHeight
        && root.querySelector('.bk-left').clientWidth <= 18 * parseFloat(getComputedStyle(document.documentElement).fontSize)) {
        const tiles = [...root.querySelectorAll('.bk-stage .bk-pip-tile')].filter(seen).map(node => node.getBoundingClientRect());
        if (tiles.some(tile => faces.some(face => over(tile, face)))) problems.push('a party tile covers a face');
    }
    if (notice.some(box => heading.some(line => over(box, line)))) problems.push('the notice covers the place title');
    if (names.some(box => faces.some(face => over(box, face)))) problems.push('a name covers a face');
    if ((flat?.names ?? names).some(box => (flat?.heading ?? heading).some(line => over(box, line)))) problems.push('a name covers the place title');
    return {
        problems, place, faces: faces.length, small: small.length, kind: slide.dataset.bkPageKind,
        index: Number(slide.dataset.bkPageIndex), counter: root.querySelector('.bk-story-pager .bk-pager-counter').textContent,
        words: [...slide.querySelectorAll('.bk-bubble:not([data-bk-context]) .bk-bubble-text')].map(node => node.innerText).join(' '),
        choices: [...slide.querySelectorAll('.bk-plaque .bk-plaque-text')].map(node => node.textContent).join(' '),
        choiceParts: [...slide.querySelectorAll('.bk-plaque .bk-plaque-text')].map(node => node.textContent),
        cards: [...slide.querySelectorAll('.bk-plaque, .bk-encounter')].filter(seen).map(node => node.innerText.replace(/\s+/g, ' ')).join(' '),
        buttons: [...slide.querySelectorAll('button.bk-plaque:enabled, button.bk-reroll:enabled')].map(node => node.getAttribute('aria-label') || node.textContent.trim()),
    };
});

/** Reads every page with Next alone and returns the story words in the order they were met. */
async function walk(page, view, faces, told, knownChoices = null) {
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    await expect(async () => {
        if (await previous.isEnabled()) await previous.tap();
        await expect(previous).toBeDisabled({ timeout: 200 });
    }).toPass({ timeout: 60000, intervals: [50] });
    const words = [];
    let place;
    let last;
    const strictChoices = knownChoices ? knownChoices.map(plain) : null;
    const choiceRead = strictChoices ? strictChoices.map(() => '') : null;
    let choiceLast = -1;
    // Choice fragments may continue across pages, but never skip, repeat or come back to an earlier card.
    // Boundary spaces are restored from the dealt text, since plain() trims each fragment.
    const mergeChoice = (prefix, raw, text) => {
        const part = raw.replace(/["'\u2018\u2019\u201C\u201D]/g, '').replace(/\s+/g, ' ');
        const direct = (prefix + part).replace(/ {2,}/g, ' ').replace(/^ /, '').trimEnd();
        if (direct && text.startsWith(direct)) return direct;
        if (!prefix || !part.trim()) return null;
        const spaced = (prefix + ' ' + part.trimStart()).replace(/ {2,}/g, ' ').trimEnd();
        return spaced && text.startsWith(spaced) ? spaced : null;
    };
    const advanceChoices = (read, progress, previous) => {
        const parts = (read.choiceParts ?? []).filter(part => plain(part));
        const next = [...progress];
        let lastIndex = previous;
        for (const part of parts) {
            let merged = '';
            const at = strictChoices.findIndex((text, i) => {
                if (i < lastIndex || next[i] === text) return false;
                merged = mergeChoice(next[i], part, text);
                return Boolean(merged);
            });
            if (at < 0) return null;
            next[at] = merged;
            lastIndex = at;
        }
        return { next, lastIndex, parts };
    };
    for (let turned = 0; turned < 200; turned++) {
        await settle(page);
        let read;
        await expect.poll(async () => {
            read = await readPage(page);
            // A page turn may lay a story out anew. Next then opens the page that starts with the words after the last ones read.
            // A re-fit can keep the same page total and move a boundary, or change the total and place the continuation on an earlier page.
            // Either way the landing page must continue the story, or, once every story word has been read, hold a dealt choice or the waiting card.
            const readSoFar = plain(words.join(' '));
            const dealtTexts = [...CHOICES, FIGHT.text].map(plain);
            const parts = (read.choiceParts ?? []).map(plain).filter(Boolean);
            const knownChoice = parts.length > 0
                && parts.every(part => dealtTexts.some(text => text.includes(part) || part.includes(text)));
            const choice = strictChoices ? advanceChoices(read, choiceRead, choiceLast) : null;
            const refitted = last && read.counter.split('/')[1] !== last.counter.split('/')[1] && read.index > 0 && read.words.length > 0;
            const ahead = last && (read.index > last.index || refitted)
                && !(read.words === last.words && read.choices === last.choices);
            const goesOn = ahead && (read.words
                ? told.startsWith(plain([...words, read.words].join(' ')))
                : readSoFar === told && (read.kind === 'working'
                    || (read.kind === 'choices' && (strictChoices ? choice?.parts.length > 0 : knownChoice))));
            const follows = (read.index === (last ? last.index + 1 : 0) || Boolean(goesOn))
                && (!strictChoices || Boolean(choice));
            return follows && read.problems.length === 0 ? 'ok'
                : JSON.stringify({ follows, problems: read.problems, why: { kind: read.kind, index: read.index, words: read.words.slice(0, 80), choices: read.choices.slice(0, 80), parts, choice: choice?.lastIndex, all: readSoFar === told, ahead, lastIndex: last?.index, lastKind: last?.kind, lastWords: last?.words.slice(0, 80), lastCounter: last?.counter } });
        }, { message: `${view}, page ${turned + 1}` }).toBe('ok');
        if (strictChoices) {
            const advanced = advanceChoices(read, choiceRead, choiceLast);
            choiceRead.splice(0, choiceRead.length, ...advanced.next);
            choiceLast = advanced.lastIndex;
        }
        const [before, after] = [last, read].map(one => one?.counter.split('/')[1].trim());
        if (last && before !== after) console.log(`page count changed: ${view}, from ${last.counter} to ${read.counter}`);
        last = read;
        place ??= read.place;
        for (const [button, [x, y]] of read.place.entries()) {
            expect(Math.abs(x - place[button][0]) <= 1 && Math.abs(y - place[button][1]) <= 1, `${view}, ${read.counter}: ${button ? 'Next' : 'Previous'} stays in its place`).toBe(true);
        }
        faces.count += read.faces;
        words.push(read.words);
        (faces.choices ??= []).push(read.choices);
        (faces.cards ??= []).push(read.cards);
        (faces.buttons ??= []).push(...read.buttons);
        // The real button of a choice stands whole on its last page.
        for (const plaque of await page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"] button:is(.bk-plaque, .bk-reroll):enabled`).all()) await plaque.tap({ trial: true, timeout: 5000 });
        if (!await next.isEnabled()) return plain(words.join(' '));
        await next.tap();
    }
    throw new Error(`${view}: the last page was not reached`);
}

/** Opens a story with one finished turn, told by somebody with an expression, directly on the smallest screen. `dealt` adds a fight and an unspent reroll. */
async function openTurn(app, kind, noticed, dealt = false, scene = null, desktop = false, variant = null) {
    const said = noticed === 'checks' ? `${SAID} ${MORE}` : SAID;
    const told = plain([TOLD, said, ASKED].join(' '));
    const { page } = await openAccount(app, desktop ? { contextOptions: { hasTouch: true } } : { phone: true });
    const open = kind === 'kamige' ? () => openKamige(page) : () => openMode(page);
    await open();
    if (kind === 'kamige') {
        if (desktop) {
            // The look decides whether the story turns pages: choose NVL Overlay as the player would.
            await press(page, page.locator(`${ROOT} .bk-hall .bk-studio-open`), false);
            await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
            await press(page, page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='nvl-overlay']`), false);
            await press(page, page.locator(`${ROOT} .bk-studio-back`), false);
            await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        }
        await beginStory(page, 'Twelve for Supper', true);
        await closeStageCard(page, true);
    } else {
        await beginCampaign(page, { phone: true });
        await waitForChoices(page);
    }
    // Phones use the Act or speak sheet; a wide layout offers the free-action pill directly.
    const pill = page.locator(`${ROOT} .bk-story-pager :is(.bk-act-speak-pill, .bk-free-action-pill):not([hidden])`).first();
    if (await pill.count()) {
        await goToChoice(page, pill, true);
        await pill.tap();
    }
    const freeAction = page.locator('#bk-free-action-input');
    await expect(freeAction).toBeVisible({ timeout: 30000 });
    await freeAction.fill('I wipe the rain from the glass and look for anyone moving inside.');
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
    // Opening a Talk answers with the whole story too: it must tell the same turn, or the pages change under the reader.
    await page.route(url => /\/campaigns\/[^/]+(?:\/choose)?$/.test(url.pathname), async route => {
        if (route.request().method() !== (route.request().url().endsWith('/choose') ? 'POST' : 'GET')) return route.fallback();
        const response = await route.fetch();
        const json = await response.json();
        const turn = json.state?.turns?.at(-1);
        if (turn) {
            const speaker = kind === 'kamige' ? 'kit-arkwright' : 'vicar-ambrose';
            if (kind !== 'kamige') (json.state.npcs ??= []).push({ id: speaker, name: 'Ambrose Bellamy', role: 'Vicar of Fenwick' });
            const original = turn.lines ?? [];
            turn.lines = [
                { tag: 'narrate', text: TOLD },
                { tag: 'say', speaker, expression: 'wince', text: said },
                { tag: 'say', speaker, text: ASKED },
            ];
            if (variant) {
                const say = original.find(line => line.tag === 'say') || {};
                const aside = original.find(line => line.tag === 'aside') || {};
                const sayLine = { tag: 'say', speaker: say.speaker, speakerName: say.speakerName, expression: 'flustered', text: 'I saw it.' };
                const asideLine = { tag: 'aside', speaker: aside.speaker ?? null, speakerName: aside.speakerName ?? null, role: aside.role ?? null, expression: 'flustered', text: 'Fine.' };
                turn.lines = variant === 'asideOnly' ? [asideLine] : variant === 'sayOnly' ? [sayLine] : [sayLine, asideLine];
            }
        }
        if (!noticed && json.storyteller) json.storyteller.notice = null;
        if (turn && scene) Object.assign(json.state.scene, scene);
        if (turn && noticed === 'checks') {
            json.storyteller = { ...json.storyteller, notice: { step: 'action', reason: 'checks_failed', detail: '', route: { attempts: [{ label: 'Current chat connection', reason: 'checks_failed' }] } } };
            Object.assign(json.state.scene, { title: 'The thirteenth fork', locationName: 'Bus Stop Shop' });
            // Keep exactly the fixture cards: two long choices, then Fight only when it is dealt.
            json.state.choices ??= {};
            const offered = json.state.choices.offered ?? [];
            json.state.choices.offered = CHOICES.map((text, i) => ({ ...CARD, ...offered[i], id: offered[i]?.id ?? `walk-${i + 1}`, text }));
            if (dealt) {
                Object.assign(json.state.choices, { encounter: FIGHT, turnRerollsUsed: 0 });
                delete json.state.choices.rerollsLeft;
            } else {
                delete json.state.choices.encounter;
            }
        }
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
    return {
        page, show, told,
        choices: noticed === 'checks' ? [...CHOICES, ...(dealt ? [FIGHT.text] : [])] : null,
    };
}

for (const kind of ['kamige', 'campaign']) for (const noticed of [true, false]) {
    test(`every page of a phone story is whole and clear with Next alone: ${kind}, ${noticed ? 'with the connection notice' : 'without a notice'}`, async ({ app }, info) => {
        test.setTimeout(600000);
        const { page, show, told } = await openTurn(app, kind, noticed);
        const faces = { count: 0 };
        for (const [w, h, text] of VIEWS) {
            await show(w, h, text);
            expect(await walk(page, `${w}x${h} at ${text}`, faces, told)).toContain(told);
            await screenshot(page, info, `walk-${kind}-${noticed ? 'notice' : 'plain'}-${w}x${h}-${parseInt(text)}`);
        }
        expect(faces.count, 'faces were on the stage to be measured').toBeGreaterThan(0);

        // Here Choices needs a second row at ordinary text. The buttons keep their words, and their row when Choices goes.
        await show(360, 800, '100%');
        expect(await walk(page, '360x800 at 100%', faces, told)).toContain(told);
        // The compact notice still turns them into icons.
        for (const [name, words] of noticed ? [] : [['prev', 'Previous'], ['next', 'Next']]) {
            const label = page.locator(`${ROOT} .bk-story-pager .bk-pager-${name}`);
            await expect(label).toContainText(words);
            expect(await label.evaluate(node => Math.min(...[node, ...node.querySelectorAll('span')].map(part => parseFloat(getComputedStyle(part).fontSize)))), `${words} is written out`).toBeGreaterThan(8);
        }

        // Talking to somebody changes the choices; the same rules hold.
        await show(360, 640, '150%');
        const chip = page.locator(`${ROOT} .bk-story-pager .bk-talk-chip:not([disabled])`).first();
        await goToChoice(page, chip, true);
        await chip.tap();
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-talk-line`).first()).toBeAttached({ timeout: 30000 });
        expect(await walk(page, 'Talk at 360x640 and 150%', faces, told)).toContain(told);
        await screenshot(page, info, `walk-${kind}-${noticed ? 'notice' : 'plain'}-talk`);
    });
}

for (const kind of ['kamige', 'campaign']) for (const layouts of [LAYOUTS.slice(0, 5), LAYOUTS.slice(5)]) {
    test(`a small phone with large text and a notice shows every page whole: ${kind}, ${layouts.join(', ')}`, async ({ app }, info) => {
        test.setTimeout(600000);
        const { page, show, told } = await openTurn(app, kind, true);
        for (const layout of layouts) {
            await show(360, 640, '150%', layout);
            expect(await walk(page, layout, { count: 0 }, told)).toContain(told);
            await screenshot(page, info, `walk-${kind}-${layout}`);
        }
        if (kind !== 'kamige') return;
        // Sideways, three names without pictures must leave the face its room above the notice.
        for (const layout of layouts) for (const [w, h] of [[852, 393], [780, 420]]) {
            const faces = { count: 0 };
            await show(w, h, '150%', layout);
            expect(await walk(page, `${layout} at ${w}x${h}`, faces, told)).toContain(told);
            expect(faces.count, `${layout} at ${w}x${h}: faces were measured`).toBeGreaterThan(0);
            await screenshot(page, info, `walk-${kind}-${layout}-${w}x${h}`);
        }
    });
}

for (const layouts of [LAYOUTS.slice(0, 5), LAYOUTS.slice(5)]) {
    test(`a closed notice leaves every face clear on a short sideways phone at ordinary text: ${layouts.join(', ')}`, async ({ app }, info) => {
        test.setTimeout(600000);
        const { page, show } = await openTurn(app, 'kamige', true);
        const [previous, next] = ['prev', 'next'].map(name => page.locator(`${ROOT} .bk-story-pager .bk-pager-${name}`));
        for (const layout of layouts) for (const [w, h] of [[667, 375], [740, 360], [852, 393]]) {
            const view = `${layout} at ${w}x${h}`;
            await show(w, h, '100%', layout);
            await expect(async () => {
                if (await previous.isEnabled()) await previous.tap();
                await expect(previous).toBeDisabled({ timeout: 200 });
            }).toPass({ timeout: 60000, intervals: [50] });
            let faces = 0;
            for (let turned = 0; ; turned++) {
                expect(turned, `${view}: the last page is reached`).toBeLessThan(60);
                await settle(page);
                await expect.poll(async () => (await readPage(page)).problems, { message: `${view}, page ${turned + 1}` }).toEqual([]);
                expect(await noticeReachable(page), `${view}, page ${turned + 1}: the notice can be reached`).toBe('');
                faces += (await readPage(page)).faces;
                if (w === 852 && ['casebook-column', 'storybook-folio'].includes(layout)) expect((await readPage(page)).small, `${view}: the small portraits were measured`).toBeGreaterThan(0);
                if (layout === 'nvl-overlay' && w < 852) {
                    expect(await page.evaluate(() => {
                        const stage = document.querySelector('#bk-root .bk-stage').getBoundingClientRect();
                        const title = document.createRange();
                        title.selectNodeContents(document.querySelector('#bk-root .bk-stage .bk-scene-title'));
                        const words = [...title.getClientRects()];
                        return [...document.querySelectorAll('#bk-root .bk-actor-slot[data-bk-fit="head"]')].filter(slot => slot.getClientRects().length && getComputedStyle(slot).visibility !== 'hidden').map(slot => {
                            const { left, top, right, bottom, width, height } = slot.getBoundingClientRect();
                            return { size: [Math.round(width), Math.round(height)], whole: left >= stage.left && right <= stage.right + 0.5 && top >= stage.top && bottom <= stage.bottom + 0.5, onTitle: words.some(box => box.right > left + 1 && box.left < right - 1 && box.bottom > top + 1 && box.top < bottom - 1) };
                        }).filter(frame => String(frame.size) !== '112,112' || !frame.whole || frame.onTitle);
                    }), `${view}, page ${turned + 1}: the round portrait keeps its size, above the tabs and clear of the title`).toEqual([]);
                }
                if (!await next.isEnabled()) break;
                await next.tap();
            }
            expect(faces, `${view}: faces were measured`).toBeGreaterThan(0);
            await screenshot(page, info, `notice-${layout}-${w}x${h}`);
        }
    });
}

test('a tight Storyteller notice on a sideways Folio phone sits in the story column and opens and closes whole', async ({ app }, info) => {
    test.setTimeout(180000);
    const { page, show } = await openTurn(app, 'kamige', 'checks');
    await show(667, 375, '100%', 'storybook-folio');
    const notice = page.locator(`${ROOT} .bk-manuscript > .bk-table-notice`);
    const card = notice.locator('.bk-storyteller-notice');
    const more = notice.getByRole('button', { name: 'Read the whole notice', exact: true });
    const active = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
    await expect(notice).toHaveAttribute('data-bk-tight', '');
    await expect(card).toBeVisible();
    const state = () => card.evaluate(node => {
        const root = document.querySelector('#bk-root');
        const rect = el => el.getBoundingClientRect();
        const over = (a, b) => Boolean(a && b) && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        const inside = (inner, outer) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
        const tabs = rect(root.querySelector('.bk-tabs'));
        const frame = { left: 0, top: 0, right: innerWidth, bottom: tabs.top + 1 };
        const cardBox = rect(node);
        const status = root.querySelector('.bk-table-view > .bk-strip');
        const statusBox = status?.getClientRects().length ? rect(status) : null;
        const pageBox = rect(root.querySelector('.bk-story-pager .bk-page[data-bk-active="true"]'));
        const faces = [...root.querySelectorAll('.bk-stage .bk-actor-slot[data-bk-fit="head"]:not([hidden]), .bk-gm-face, .bk-actor-sprite')]
            .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden').map(rect).filter(box => box.width > 1 && box.height > 1);
        const text = node.querySelector('.bk-storyteller-notice-text');
        const textBox = rect(text);
        const actions = [...node.querySelectorAll('.bk-storyteller-notice-actions > button:not([hidden])')].map(el => {
            const box = rect(el);
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return { box, hit: hit === el || el.contains(hit), width: box.width, height: box.height };
        });
        const toggle = node.querySelector('.bk-storyteller-notice-more');
        const toggleBox = toggle ? rect(toggle) : null;
        const toggleHit = toggleBox ? document.elementFromPoint(toggleBox.left + toggleBox.width / 2, toggleBox.top + toggleBox.height / 2) : null;
        const controls = [...root.querySelectorAll('.bk-story-pager :is(.bk-pager-bar, .bk-reader) button:not([hidden])')]
            .filter(el => el.getClientRects().length).map(el => {
                const box = rect(el);
                const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                return { name: (el.getAttribute('aria-label') || el.textContent).trim(), hit: hit === el || el.contains(hit), width: box.width, height: box.height };
            });
        const open = 'bkOpen' in node.dataset;
        return {
            open,
            expanded: toggle?.getAttribute('aria-expanded') ?? null,
            onScreen: inside(rect(node.parentElement), frame) && inside(cardBox, frame),
            statusClear: !over(cardBox, statusBox),
            pageClear: !over(cardBox, pageBox),
            facesClear: faces.length > 0 && faces.every(face => !over(cardBox, face)),
            textWhole: !open || (text.scrollHeight <= text.clientHeight + 2 && text.scrollWidth <= text.clientWidth + 2 && inside(textBox, frame)),
            actionsWhole: actions.length >= 3 && actions.every(action => action.hit && action.width >= 43.5 && action.height >= 43.5 && inside(action.box, frame)),
            toggleWhole: Boolean(toggle?.getClientRects().length && toggleBox && (toggleHit === toggle || toggle.contains(toggleHit))),
            controlsWhole: controls.length >= 5 && controls.every(control => control.name && control.hit && control.width >= 43.5 && control.height >= 43.5),
        };
    });
    const closed = await state();
    expect(closed).toMatchObject({ open: false, expanded: 'false', onScreen: true, statusClear: true, pageClear: true, facesClear: true, actionsWhole: true, toggleWhole: true, controlsWhole: true });
    await expect(active).not.toHaveClass(/bk-page--full-content/);
    await expect.poll(async () => (await readPage(page)).problems).toEqual([]);
    await more.tap();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => (await state()).open).toBe(true);
    const opened = await state();
    expect(opened).toMatchObject({ open: true, expanded: 'true', onScreen: true, statusClear: true, pageClear: true, facesClear: true, actionsWhole: true, toggleWhole: true, textWhole: true, controlsWhole: true });
    expect(await card.locator('.bk-storyteller-notice-text').innerText()).toContain('The house rules judged your action.');
    for (const name of ['Storyteller model', 'Connections', 'Dismiss']) await notice.getByRole('button', { name, exact: true }).tap({ trial: true });
    await screenshot(page, info, 'folio-tight-notice-open');
    await more.tap();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(async () => (await state()).open).toBe(false);
    const returned = await state();
    expect(returned).toMatchObject({ open: false, expanded: 'false', onScreen: true, statusClear: true, pageClear: true, facesClear: true, actionsWhole: true, toggleWhole: true, controlsWhole: true });
    await expect.poll(async () => (await readPage(page)).problems).toEqual([]);
    await screenshot(page, info, 'folio-tight-notice-closed');
});

test('on a wide screen the names stand clear of the place title in Tactical Minimal', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page, show } = await openTurn(app, 'kamige', false);
    await show(1280, 900, '100%', 'tactical-minimal');
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    await expect(async () => {
        if (await previous.isEnabled()) await previous.tap();
        await expect(previous).toBeDisabled({ timeout: 200 });
    }).toPass({ timeout: 60000, intervals: [50] });
    await settle(page);
    await expect(page.locator(`${ROOT} .bk-stage-cast > span`).first()).toBeVisible();
    await expect(page.locator(`${ROOT} .bk-scene-title`)).toBeVisible();
    await expect.poll(async () => (await readPage(page)).problems.filter(problem => problem.startsWith('a name covers'))).toEqual([]);
    await screenshot(page, info, 'names-tactical-minimal-1280x900');
});

test('Tactical Minimal keeps the place and names visible around the art on a short phone', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page, show } = await openTurn(app, 'kamige', false, false, { title: 'Bus Stop Shop', locationName: 'Bus Stop Shop' });
    await show(360, 640, '150%', 'tactical-minimal');
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    await expect(async () => {
        if (await previous.isEnabled()) await previous.tap();
        await expect(previous).toBeDisabled({ timeout: 200 });
    }).toPass({ timeout: 60000, intervals: [50] });
    const stage = page.locator(`${ROOT} .bk-stage`);
    const active = page.locator(`${ROOT} .bk-page[data-bk-active="true"]`);
    for (let index = 1; index <= 2; index++) {
        await expect(active).toHaveAttribute('data-bk-page-index', String(index - 1));
        await expect(stage.locator('.bk-scene-title')).toHaveText('Bus Stop Shop');
        await expect(stage.locator('.bk-scene-title')).toBeVisible();
        if (index === 1) await expect(stage.locator('.bk-stage-cast > span').filter({ hasText: 'Kit Arkwright' })).toBeVisible();
        await settleCssTransitions(page);
        await expect.poll(() => stage.evaluate((node, index) => {
            const room = node.getBoundingClientRect();
            const shown = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible' && Number(getComputedStyle(el).opacity) > 0;
            const sprites = [...node.querySelectorAll('.bk-actor-slot[data-bk-fit="head"] img')].filter(img => shown(img) && img.naturalWidth);
            const portraits = [...node.querySelectorAll('.bk-crest, .bk-stage-crest')].filter(shown);
            // Page 1 shows the figure and the portrait; page 2 shows whatever art it has.
            if (index === 1 && (!sprites.length || !portraits.length)) return ['the figure and the portrait must both be on stage'];

            // Pointer hit testing skips these noninteractive pictures. Sample the painted sprite, including its body.
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(room.width);
            canvas.height = Math.ceil(room.height);
            const paint = canvas.getContext('2d');
            for (const img of sprites) {
                const box = img.getBoundingClientRect();
                if (img.closest('.bk-actor-slot').dataset.bkCutout === 'true') paint.drawImage(img, box.left - room.left, box.top - room.top, box.width, box.height);
                else paint.fillRect(box.left - room.left, box.top - room.top, box.width, box.height);
            }
            for (const portrait of portraits) {
                const box = portrait.getBoundingClientRect();
                paint.fillRect(box.left - room.left, box.top - room.top, box.width, box.height);
            }
            const problems = [];
            let titleLines = 0;
            for (const label of node.querySelectorAll('.bk-scene-title, .bk-scene-location, .bk-stage-cast > span')) {
                if (!label.textContent.trim() || !shown(label)) continue;
                const text = document.createRange();
                text.selectNodeContents(label);
                for (const box of text.getClientRects()) {
                    if (!box.width || !box.height) continue;
                    if (label.matches('.bk-scene-title')) titleLines++;
                    if (box.left < room.left - 1 || box.right > room.right + 1 || box.top < room.top - 1 || box.bottom > room.bottom + 1) {
                        problems.push(`cut: ${label.textContent}`);
                        continue;
                    }
                    const x = Math.ceil(box.left - room.left), y = Math.ceil(box.top - room.top);
                    const w = Math.floor(box.right - room.left) - x, h = Math.floor(box.bottom - room.top) - y;
                    if (w > 0 && h > 0 && paint.getImageData(x, y, w, h).data.some((value, i) => i % 4 === 3 && value > 100)) {
                        problems.push(`art over ${label.textContent} [${label.className} at ${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}x${Math.round(box.height)} translate=${label.style.translate || 'none'} inline=${label.style.inlineSize || 'auto'} block=${label.style.blockSize || 'auto'}]`);
                    }
                }
            }
            if (!titleLines) problems.push('there are no visible title words to measure');
            return problems;
        }, index), `the full title and names are clear on page ${index}`).toEqual([]);
        await screenshot(page, info, `names-tactical-minimal-360x640-page-${index}`);
        if (index === 1) await next.tap();
    }
});

test('Phantom Stage keeps the place title and location clear of the figure on a short phone', async ({ app }, info) => {
    const { page, show } = await openTurn(app, 'campaign', false, false, { title: 'The thirteenth fork', locationName: 'Saltmere Quay' });
    await show(360, 640, '150%', 'phantom-stage');
    const pager = page.locator(`${ROOT} .bk-story-pager`);
    const previous = pager.locator('.bk-pager-prev');
    const next = pager.locator('.bk-pager-next');
    const choiceOnPage = async () => page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"] .bk-plaque .bk-plaque-text`).first().isVisible().catch(() => false);
    for (let i = 0; i < 120 && await previous.isEnabled(); i++) {
        await previous.tap();
        await settle(page);
    }
    await expect(previous, 'the first page is reached').toBeDisabled();
    let found = false;
    for (let i = 0; i < 120; i++) {
        await settle(page);
        if (await choiceOnPage()) {
            found = true;
            break;
        }
        if (!(await next.isEnabled())) break;
        await next.tap();
    }
    expect(found, 'a choice page is shown').toBe(true);
    const stage = page.locator(`${ROOT} .bk-stage`);
    await expect.poll(() => stage.evaluate(node => {
        const room = node.getBoundingClientRect();
        const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible' && Number(getComputedStyle(el).opacity) > 0;
        const story = node.closest('.bk-left')?.querySelector('.bk-manuscript')?.getBoundingClientRect();
        if (!story) return ['the manuscript is not on screen'];
        const figures = [...node.querySelectorAll('.bk-actor-slot[data-bk-fit="head"] img, .bk-crest, .bk-stage-crest')]
            .filter(el => shown(el) && (!el.matches('img') || el.naturalWidth));
        if (!figures.some(el => el.matches('.bk-actor-slot img'))) return ['the figure is not on stage'];
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(room.width);
        canvas.height = Math.ceil(room.height);
        const paint = canvas.getContext('2d');
        for (const figure of figures) {
            const box = figure.getBoundingClientRect();
            if (figure.matches('.bk-actor-slot img') && figure.closest('.bk-actor-slot').dataset.bkCutout === 'true') {
                paint.drawImage(figure, box.left - room.left, box.top - room.top, box.width, box.height);
            } else {
                paint.fillRect(box.left - room.left, box.top - room.top, box.width, box.height);
            }
        }
        const problems = [];
        const title = node.querySelector('.bk-scene-title');
        const location = node.querySelector('.bk-scene-location');
        for (const [label, expected] of [[title, 'The thirteenth fork'], [location, 'Saltmere Quay']]) {
            if (!label || !shown(label)) {
                problems.push(`missing visible ${expected}`);
                continue;
            }
            if (label.textContent.trim() !== expected) {
                problems.push(`unexpected text ${label.textContent.trim()}`);
                continue;
            }
            const text = document.createRange();
            text.selectNodeContents(label);
            const boxes = [...text.getClientRects()].filter(box => box.width > 0 && box.height > 0);
            if (!boxes.length) {
                problems.push(`no visible text rectangles for ${expected}`);
                continue;
            }
            for (const box of boxes) {
                if (box.left < room.left - 1 || box.right > room.right + 1 || box.top < room.top - 1 || box.bottom > room.bottom + 1) {
                    problems.push(`cut: ${expected}`);
                    continue;
                }
                if (box.bottom > story.top + 1) {
                    problems.push(`${expected} overlaps the manuscript`);
                    continue;
                }
                const x = Math.ceil(box.left - room.left), y = Math.ceil(box.top - room.top);
                const w = Math.floor(box.right - room.left) - x, h = Math.floor(box.bottom - room.top) - y;
                if (w > 0 && h > 0 && paint.getImageData(x, y, w, h).data.some((value, i) => i % 4 === 3 && value > 100)) {
                    problems.push(`art over ${expected}`);
                }
            }
        }
        return problems;
    }), { message: 'the place title and location are clear of the figure on Phantom Stage', timeout: 10000 }).toEqual([]);
    await screenshot(page, info, 'names-phantom-stage-360x640');
});

test('NVL Overlay keeps the cast readable with large text on a short desktop', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page, show } = await openTurn(app, 'kamige', false);
    await show(800, 600, '150%', 'nvl-overlay');
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    const active = page.locator(`${ROOT} .bk-page[data-bk-active="true"]`);
    await expect(async () => {
        if (await previous.isEnabled()) await previous.tap();
        await expect(previous).toBeDisabled({ timeout: 200 });
    }).toPass({ timeout: 60000, intervals: [50] });
    await expect(active.locator('.bk-roll-strip')).toBeVisible();

    // The fixture's second page carries no cast row, so only the first page must show the names.
    async function expectCastClear(withNames = true) {
        const names = page.locator(`${ROOT} .bk-stage-cast > span:visible`);
        if (withNames) await expect(names.first()).toBeVisible();
        await expect.poll(() => names.evaluateAll((nodes, withNames) => {
            // A page without the cast is clear too; a name that meets the story says where.
            if (!nodes.length) return withNames ? 'no names' : '';
            for (const node of nodes) {
                const stage = node.closest('.bk-stage').getBoundingClientRect();
                const story = node.closest('.bk-left').querySelector('.bk-manuscript').getBoundingClientRect();
                const words = document.createRange();
                words.selectNodeContents(node);
                const lines = [...words.getClientRects()];
                if (!lines.length) return `${node.textContent}: no lines`;
                const box = lines.find(box => !(box.left >= stage.left - 1
                    && box.right <= stage.right + 1 && box.top >= stage.top - 1 && box.bottom <= stage.bottom + 1
                    && (box.bottom <= story.top + 1 || box.left >= story.right - 1 || box.right <= story.left + 1)));
                if (box) return `${node.textContent} at ${[box.left, box.top, box.right, box.bottom].map(Math.round)} meets the story at ${[story.left, story.top, story.right, story.bottom].map(Math.round)} (stage ${[stage.left, stage.top, stage.right, stage.bottom].map(Math.round)})`;
            }
            return '';
        }, withNames), 'the names fit on the stage and stand clear of the story').toBe('');
    }

    await expectCastClear();
    const ruling = await active.locator('.bk-roll-strip').evaluate(strip => {
        const sum = strip.querySelector('.bk-roll-sum');
        return { whiteSpace: getComputedStyle(sum).whiteSpace, flexWrap: getComputedStyle(sum).flexWrap };
    });
    expect(ruling, 'the folded ruling can wrap its result inside the narrow column').toEqual({ whiteSpace: 'normal', flexWrap: 'wrap' });
    await screenshot(page, info, 'names-nvl-overlay-800x600-ruling');
    await next.tap();
    await expect(active.locator('.bk-roll-strip')).toHaveCount(0);
    await expectCastClear(false);
    await screenshot(page, info, 'names-nvl-overlay-800x600-story');
});

test('NVL Overlay leaves the ruling, story and pager clear of a default action notice with the desktop rail open', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page, show } = await openTurn(app, 'kamige', 'checks');
    const left = page.locator(`${ROOT} .bk-left`);
    const notice = left.locator(':scope > .bk-table-notice > .bk-storyteller-notice');
    const more = notice.getByRole('button', { name: 'Read the whole notice' });
    const active = left.locator('.bk-page[data-bk-active="true"]');
    const next = left.locator('.bk-pager-next');
    const previous = left.locator('.bk-pager-prev');

    async function turn(button) {
        // A normal wheel scroll must reach the button; clicking a locator would scroll it into view for us.
        // Wheel in the story panel's padding: the full-width panel scrolls itself, and a short desktop lets the table scroller take it.
        const paper = left.locator('.bk-manuscript');
        const box = await paper.boundingBox();
        const viewport = page.viewportSize();
        await page.mouse.move(box.x + 6, Math.max(1, Math.min(viewport.height - 12, box.y + box.height / 2)));
        let point;
        for (let attempt = 0; attempt < 6; attempt++) {
            point = await button.evaluate(element => {
                const box = element.getBoundingClientRect();
                const x = box.left + box.width / 2, y = box.top + box.height / 2;
                return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
            });
            if (point.hit) break;
            await page.mouse.wheel(0, point.y < 0 ? -160 : 160);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        }
        expect(point?.hit, 'the pager is reachable by normal scrolling').toBe(true);
        await page.mouse.click(point.x, point.y);
        await settleCssTransitions(page);
    }

    async function clear() {
        await expect(more).toHaveAttribute('aria-expanded', 'false');
        await expect(notice.locator('.bk-storyteller-notice-step')).toHaveText('This action check');
        await expect.poll(() => notice.evaluate(card => {
            const left = card.closest('.bk-left');
            const box = card.getBoundingClientRect();
            const page = left.querySelector('.bk-page[data-bk-active="true"]');
            return [...left.querySelectorAll('.bk-scene-title, .bk-scene-location, .bk-stage-cast > span, .bk-pager-bar button'), ...page.querySelectorAll('.bk-roll-strip, .bk-page-inner p, .bk-bubble-text')]
                .filter(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible')
                .filter(node => {
                    const part = node.getBoundingClientRect();
                    return box.left < part.right - 1 && box.right > part.left + 1 && box.top < part.bottom - 1 && box.bottom > part.top + 1;
                })
                .map(node => node.textContent);
        }), 'the notice stays clear of the stage labels, reading page and controls').toEqual([]);
    }

    for (const [width, height, zoom] of [[800, 600, '100%'], [800, 600, '150%'], [1280, 900, '150%']]) {
        await show(width, height, zoom, 'nvl-overlay');
        await expect(page.locator('#neconyan-workspace-rail')).toBeVisible();
        await expect(left.locator('.bk-scene-title')).toHaveText('The thirteenth fork');
        await expect(active).toHaveAttribute('data-bk-page-index', '0');
        await expect(active.locator('.bk-roll-strip')).toBeVisible();
        await clear();
        await more.click();
        await expect(more).toHaveAttribute('aria-expanded', 'true');
        for (const label of ['Storyteller model', 'Connections', 'Dismiss']) await expect(notice.getByRole('button', { name: label })).toBeVisible();
        await more.click();
        await clear();
        const first = await active.innerText();
        await turn(next);
        await expect(active).toHaveAttribute('data-bk-page-index', '1');
        await clear();
        expect(plain(`${first} ${await active.innerText()}`)).toContain(plain(TOLD).slice(0, 25));
        await screenshot(page, info, `nvl-action-notice-${width}x${height}-${parseInt(zoom)}`);
        await turn(previous);
        await expect(active).toHaveAttribute('data-bk-page-index', '0');
        await expect(active.locator('.bk-roll-strip')).toBeVisible();
    }
});

test('a notice that would still cover a face closes to one button, and a tap opens it whole', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page, show } = await openTurn(app, 'kamige', true);
    const host = page.locator(`${ROOT} .bk-table-notice:has(> .bk-storyteller-notice)`);
    const more = host.getByRole('button', { name: 'Read the whole notice', exact: true });
    const actions = host.locator('.bk-storyteller-notice-actions button');

    // The strip leaves the face clear here, so it stays a strip.
    await show(852, 393, '100%', 'tactical-minimal');
    await expect(host).toHaveAttribute('data-bk-tight', '');
    await expect(actions.first()).toBeVisible();

    await show(852, 393, '150%', 'tactical-minimal');
    await expect(host).toHaveAttribute('data-bk-tight', 'button');
    await expect(actions.first()).toBeHidden();
    const closed = await more.boundingBox();
    expect(Math.min(closed.width, closed.height)).toBeGreaterThanOrEqual(43.5);
    const before = await readPage(page);
    expect(before.problems).toEqual([]);
    await screenshot(page, info, 'notice-button-closed');

    await more.tap();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(actions).toHaveText(['Storyteller model', 'Connections']);
    for (const button of await actions.all()) await button.tap({ trial: true, timeout: 5000 });
    expect(await host.evaluate(node => {
        const card = node.querySelector('.bk-storyteller-notice').getBoundingClientRect();
        const text = node.querySelector('.bk-storyteller-notice-text');
        const range = document.createRange();
        range.selectNodeContents(text);
        const words = range.getBoundingClientRect();
        const tabs = node.closest('.bk-table-view').querySelector('.bk-tabs').getBoundingClientRect();
        return words.height > 0 && words.top >= card.top - 1 && words.bottom <= card.bottom + 1 && card.top >= 0 && card.bottom <= tabs.top + 1;
    }), 'the whole message stands above the tabs').toBe(true);
    await screenshot(page, info, 'notice-button-open');

    await more.tap();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(host).toHaveAttribute('data-bk-tight', 'button');
    await settle(page);
    const { counter, words } = await readPage(page);
    expect({ counter, words }).toEqual({ counter: before.counter, words: before.words });
});

for (const kind of ['kamige', 'campaign']) for (const layouts of [LAYOUTS.slice(0, 5), LAYOUTS.slice(5)]) {
    test(`a small phone shows a long speech whole under the action check notice: ${kind}, ${layouts.join(', ')}`, async ({ app }, info) => {
        test.setTimeout(600000);
        const { page, show, told, choices } = await openTurn(app, kind, 'checks');
        for (const layout of layouts) {
            await show(360, 640, '150%', layout);
            const actions = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-notice-actions button:visible`);
            await expect(actions).toHaveText(['Storyteller model', 'Connections', 'Dismiss']);
            await expect(page.locator(`${ROOT} .bk-scene-title`)).toHaveText('The thirteenth fork');
            await expect(page.locator(`${ROOT} .bk-scene-location`)).toHaveText('Bus Stop Shop');
            const met = { count: 0 };
            expect(await walk(page, layout, met, told, choices)).toContain(told);
            const read = met.choices.join('').replace(/\s+/g, '');
            for (const choice of CHOICES) expect(read, `${layout}: every word of a long choice is met`).toContain(choice.replace(/\s+/g, ''));
            await screenshot(page, info, `walk-checks-${kind}-${layout}`);
        }
    });
}

for (const kind of ['kamige', 'campaign']) for (const layouts of [LAYOUTS.slice(0, 3), LAYOUTS.slice(3, 6), LAYOUTS.slice(6)]) {
    test(`a small phone splits long speech and tall choices when a face leaves the least room: ${kind}, ${layouts.join(', ')}`, async ({ app }, info) => {
        test.setTimeout(600000);
        const { page, show, told, choices } = await openTurn(app, kind, 'checks', kind === 'campaign');
        for (const layout of layouts) {
            await show(360, 640, '150%', layout);
            // The room kept for faces ends halfway down the stage at the most, whoever stands there.
            await page.locator(`${ROOT} .bk-stage`).evaluate(stage => {
                document.querySelector('#bk-lowest-face')?.remove();
                const style = document.createElement('style');
                style.id = 'bk-lowest-face';
                style.textContent = `#bk-root .bk-left { --bk-face-end: ${Math.floor(stage.clientHeight / 2)}px !important; }`;
                document.head.append(style);
            });
            await settle(page);
            const met = { count: 0 };
            expect(await walk(page, `${layout}, least room`, met, told, choices)).toContain(told);
            // A Kamige story has no reroll, so only an ordinary story deals all four cards.
            const dealt = kind === 'campaign' ? [...CHOICES, FIGHT.text] : CHOICES;
            const read = met.choices.join('').replace(/\s+/g, '');
            for (const text of dealt) {
                expect(read, `${layout}: every word is met: ${text}`).toContain(text.replace(/\s+/g, ''));
                expect(met.buttons.some(name => name.startsWith(text)), `${layout}: its button is met: ${text}`).toBe(true);
            }
            if (kind === 'campaign') {
                expect(met.buttons, `${layout}: the reroll is met`).toContain(REROLL);
                const heldNow = await page.locator(`${ROOT} .bk-page[data-bk-active="true"]`).evaluate(slide => JSON.stringify({
                    text: slide.innerText.slice(0, 400),
                    kinds: [...slide.querySelectorAll('[class*=plaque], [class*=encounter], [class*=choice], button')].map(node => `${node.tagName.toLowerCase()}.${node.getAttribute('class')}`),
                }));
                expect(met.cards.some(text => /battle:\s*fight/i.test(text)), `${layout}: 'Battle: Fight' stands on one of its pages; pages held ${JSON.stringify(met.cards.map(text => text.slice(0, 80)))}; the open page holds ${heldNow}`).toBe(true);
            }
            await screenshot(page, info, `walk-least-room-${kind}-${layout}`);
        }
    });
}

/** One finger draws the open page aside, as far as a page turn takes. */
async function swipeNext(page) {
    const touch = await page.context().newCDPSession(page);
    const { x, y, width, height } = await page.locator(`${ROOT} .bk-story-pager .bk-pages`).boundingBox();
    const send = (type, fraction) => touch.send('Input.dispatchTouchEvent', {
        type, touchPoints: fraction === undefined ? [] : [{ x: x + width * fraction, y: y + height / 2, id: 1 }],
    });
    try {
        await send('touchStart', 0.85);
        for (let step = 1; step <= 10; step++) {
            await send('touchMove', 0.85 - step * 0.063);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        }
        await send('touchEnd');
    } finally {
        await touch.detach();
    }
}

test('a swipe onto a page that narrows its column rests on whole words, and never turns by itself', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page, show } = await openTurn(app, 'kamige', false);
    await show(852, 393, '100%', 'casebook-column');
    const pager = page.locator(`${ROOT} .bk-story-pager`);
    const next = pager.locator('.bk-pager-next');
    const track = pager.locator('.bk-pages');
    const width = () => track.evaluate(node => node.clientWidth);
    for (let turned = 0; turned < 60 && (await readPage(page)).kind !== 'choices'; turned++) {
        await next.tap();
        await settle(page);
    }
    const choices = await readPage(page);
    expect(choices.kind).toBe('choices');
    const narrow = await width();

    const back = async () => {
        while ((await readPage(page)).index >= choices.index) {
            await pager.locator('.bk-pager-prev').tap();
            await settle(page);
        }
        expect((await readPage(page)).index).toBe(choices.index - 1);
        expect(await width(), 'this page changes the width of the column').toBeGreaterThan(narrow + 1);
    };
    const record = () => track.evaluate(node => {
        const seen = window.bkSwipe = { rested: 0, frames: [] };
        node.addEventListener('scrollend', () => { seen.rested ||= performance.now(); }, { once: true });
        const look = () => {
            if (window.bkSwipe !== seen) return;
            const place = node.getBoundingClientRect();
            const index = [...node.children].findIndex(slide => slide.dataset.bkActive === 'true');
            const open = node.children[index].getBoundingClientRect();
            seen.frames.push({ rested: Boolean(seen.rested), index, off: Math.max(Math.abs(open.left - place.left), Math.abs(open.right - place.right)) });
            requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
    });
    const rested = () => page.waitForFunction(() => window.bkSwipe.rested > 0);

    await back();
    await record();
    await swipeNext(page);
    await rested();
    await page.waitForFunction(() => performance.now() - window.bkSwipe.rested > 2000);
    const frames = await page.evaluate(() => {
        const seen = window.bkSwipe.frames.filter(frame => frame.rested);
        window.bkSwipe = null;
        return seen;
    });
    await info.attach('swipe-frames', { contentType: 'application/json', body: JSON.stringify(frames) });
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.filter(frame => frame.off > 1), 'words are cut after the swipe has come to rest').toEqual([]);
    expect([...new Set(frames.map(frame => frame.index))], 'the page stays open').toEqual([choices.index]);
    expect((await readPage(page)).problems).toEqual([]);
    await screenshot(page, info, 'walk-swipe-casebook-column');

    await back();
    await record();
    await swipeNext(page);
    await rested();
    await swipeNext(page);
    // The second swipe can still be snapping when its index changes: judge it at rest, then check that it stays.
    await expect.poll(async () => {
        await settle(page);
        const read = await readPage(page);
        return { index: read.index, problems: read.problems };
    }, { timeout: 8000, message: 'the second swipe comes to rest in its own slot, on whole words' }).toEqual({ index: choices.index + 1, problems: [] });
    await page.waitForTimeout(2000);
    const { index, problems } = await readPage(page);
    expect({ index, problems }, 'and never turns by itself').toEqual({ index: choices.index + 1, problems: [] });
});

for (const kind of ['kamige', 'campaign']) {
    test(`the open table menu lies above the story in every layout: ${kind}`, async ({ app }, info) => {
        test.setTimeout(420000);
        const { page, show } = await openTurn(app, kind, false);
        const button = page.locator(`${ROOT} .bk-menu-button`);
        const menu = page.locator(`${ROOT} .bk-menu`);
        // Figures let taps through, so a hit test misses them: here they take taps and fill the scene behind the menu.
        await page.addStyleTag({ content: '#bk-root .bk-actor-slot { position: fixed !important; inset: 0 !important; width: 100% !important; height: 100% !important; pointer-events: auto !important; }' });
        for (const [w, h] of [[852, 393], [1280, 900]]) {
            for (const layout of LAYOUTS) {
                const view = `${layout} at ${w}x${h}`;
                await show(w, h, '100%', layout);
                await button.tap();
                await expect(menu.locator('[role="menuitem"]').first(), view).toBeVisible();
                await expect.poll(() => menu.evaluate(open => [...open.querySelectorAll('[role^="menuitem"]')].filter(entry => entry.getClientRects().length).flatMap(entry => {
                    entry.scrollIntoView({ block: 'nearest' });
                    const box = entry.getBoundingClientRect();
                    const covered = [[.5, .5], [.06, .5], [.94, .5], [.5, .1], [.5, .9]]
                        .some(([x, y]) => !entry.contains(document.elementFromPoint(box.left + box.width * x, box.top + box.height * y)));
                    return covered ? [entry.textContent.trim()] : [];
                })), { message: `${view}: entries under something else` }).toEqual([]);
                expect(await menu.evaluate(open => {
                    const box = open.getBoundingClientRect();
                    return document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2).some(node => node.closest('.bk-actor-slot'));
                }), `${view}: a figure lies behind the menu`).toBe(true);
                await button.tap();
                await expect(menu, view).toBeHidden();
            }
            await button.tap();
            if (w === 852) await screenshot(page, info, `table-menu-${kind}-sideways`);
            await menu.getByRole('menuitem', { name: 'Table Studio' }).tap();
            const leave = page.locator(`${ROOT} .bk-studio-back`);
            await expect(leave, `${w}x${h}: Table Studio opens`).toBeVisible({ timeout: 30000 });
            await leave.tap();
            await expect(button).toBeVisible({ timeout: 30000 });
        }
    });
}

// A real pointer lands on the pager, not on the character sheet that goes below the story on a narrow table.
test('NVL Overlay on a short desktop with the rail keeps its pager above the sheet', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page, show } = await openTurn(app, 'kamige', 'checks', false, null, true);
    const left = page.locator(`${ROOT} .bk-left`);
    const next = left.locator('.bk-pager-next');
    const previous = left.locator('.bk-pager-prev');
    const active = left.locator('.bk-page[data-bk-active="true"]');
    const hit = button => button.evaluate(node => {
        const box = node.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        if (y < 0 || y >= innerHeight) return 'off-screen';
        const found = document.elementFromPoint(x, y);
        return found === node || node.contains(found) ? '' : `covered by ${found?.className}`;
    });
    const centre = async button => button.evaluate(node => {
        const box = node.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    const compactReport = () => page.evaluate(query => {
        const root = document.querySelector('#bk-root');
        const left = root.querySelector('.bk-left');
        const scroll = root.querySelector('.bk-scroll');
        const stage = left.querySelector('.bk-stage');
        const manuscript = left.querySelector('.bk-manuscript');
        const pager = left.querySelector('.bk-story-pager');
        const track = pager.querySelector('.bk-pages');
        const page = track.querySelector('.bk-page[data-bk-active="true"]');
        const ruling = page?.querySelector('.bk-roll-strip');
        const notice = left.querySelector(':scope > .bk-table-notice');
        const box = node => node.getBoundingClientRect();
        const visible = node => Boolean(node?.getClientRects().length) && getComputedStyle(node).visibility !== 'hidden';
        const overlaps = (a, b) => Boolean(a && b) && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        const pageBox = box(page);
        const scrollBox = box(scroll);
        const lineBoxes = [];
        const range = document.createRange();
        for (const node of page.querySelectorAll('.bk-bubble-text')) {
            if (!visible(node)) continue;
            range.selectNodeContents(node);
            for (const line of range.getClientRects()) {
                if (line.width > 1 && line.height > 1) lineBoxes.push(line);
            }
        }
        const within = (frameBox, frame) => frameBox.left >= frame.left - 1 && frameBox.right <= frame.right + 1 && frameBox.top >= frame.top - 1 && frameBox.bottom <= frame.bottom + 1;
        const rulingBox = ruling ? box(ruling) : null;
        const rulingSummary = ruling?.querySelector('.bk-roll-sum');
        const noticeBox = notice && visible(notice) && notice.textContent.trim() ? box(notice) : null;
        const pagerBar = box(pager.querySelector('.bk-pager-bar'));
        const style = node => getComputedStyle(node);
        const faces = [...root.querySelectorAll('.bk-stage .bk-actor-slot')].filter(slot => visible(slot) && Number(style(slot).opacity) > 0.9 && slot.querySelector('img')?.naturalWidth && !slot.dataset.bkInitials).map(slot => {
            if (slot.dataset.bkRole === 'player') {
                const image = box(slot.querySelector('img'));
                return { left: image.left + image.width * 0.44, right: image.left + image.width * 0.56, top: image.top + image.height * 0.09, bottom: image.top + image.height * 0.165 };
            }
            const slotBox = box(slot);
            const [x, y, size] = ['x', 'y', 's'].map(name => parseFloat(slot.style.getPropertyValue(`--bk-head-${name}`)));
            return { left: slotBox.left + x - size * 0.25, right: slotBox.left + x + size * 0.25, top: slotBox.top + y + size * 0.15, bottom: slotBox.top + y + size * 0.65 };
        });
        return {
            media: matchMedia(query).matches,
            pageIndex: page ? Number(page.dataset.bkPageIndex) : -1,
            prosePresent: Boolean(page?.querySelector('.bk-bubble-text')?.textContent.trim()),
            unread: Boolean(window.CSS?.highlights?.has?.('bk-unread')),
            pageHeight: page.clientHeight,
            pageScrollHeight: page.scrollHeight,
            pageScrollTop: page.scrollTop,
            pageBottom: pageBox.bottom,
            trackHeight: track.clientHeight,
            linesReadable: lineBoxes.filter(line => within(line, pageBox) && within(line, scrollBox)).length,
            lastLineVisible: lineBoxes.length > 0 && within(lineBoxes.at(-1), pageBox) && within(lineBoxes.at(-1), scrollBox),
            linesTotal: lineBoxes.length,
            ruling: ruling ? { whole: within(rulingBox, pageBox) && within(rulingBox, scrollBox), wide: !rulingSummary || rulingSummary.scrollWidth <= rulingSummary.clientWidth + 1 } : null,
            pagerBarTop: pagerBar.top,
            pagerDisplay: style(pager).display,
            manuscriptOverflow: style(manuscript).overflowY,
            manuscriptMinWidth: parseFloat(style(manuscript).minWidth),
            rollWhiteSpace: rulingSummary ? style(rulingSummary).whiteSpace : null,
            faces: faces.length,
            facesCovered: faces.filter(face => overlaps(face, box(manuscript)) || overlaps(face, noticeBox) || overlaps(face, pagerBar)).length,
            leftHeight: left.getBoundingClientRect().height,
            stageHeight: stage.getBoundingClientRect().height,
            scrollTop: scroll.scrollTop,
            scrollClient: scroll.clientHeight,
            scrollContent: scroll.scrollHeight,
            readerButtons: pager.querySelectorAll('.bk-reader button:not([hidden])').length,
        };
    }, COMPACT_NVL);
    const settleReader = async (index, label) => {
        await expect(active).toHaveAttribute('data-bk-page-index', String(index));
        await page.waitForFunction(() => {
            const open = document.querySelector('#bk-root .bk-page[data-bk-active="true"]');
            const prose = open?.querySelector('.bk-bubble-text');
            return Boolean(prose?.textContent.trim()) && !window.CSS?.highlights?.has?.('bk-unread');
        });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const report = await compactReport();
        expect(report.pageIndex, `${label}: the page with prose is active`).toBe(index);
        expect(report.prosePresent, `${label}: the page still holds its text`).toBe(true);
        expect(report.unread, `${label}: the reader has no hidden unread words`).toBe(false);
    };
    const checkPageEnd = async (index, label) => {
        const top = await compactReport();
        const scrolls = top.pageScrollHeight > top.pageHeight + 1;
        if (scrolls) {
            await active.evaluate(node => { node.scrollTo(0, node.scrollHeight); });
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        }
        const end = await compactReport();
        expect(end.pageIndex, `${label}: page ${index + 1} stays the open page while checking its end`).toBe(index);
        expect(end.prosePresent, `${label}: page ${index + 1} still holds its text at its end`).toBe(true);
        expect(end.unread, `${label}: page ${index + 1} has no hidden unread words at its end`).toBe(false);
        if (scrolls) expect(end.pageScrollTop, `${label}: page ${index + 1} scrolls to its end`).toBeGreaterThan(0);
        expect(end.linesReadable, `${label}: the words at the end of page ${index + 1} are readable`).toBeGreaterThan(0);
        expect(end.lastLineVisible, `${label}: the last actual story line of page ${index + 1} is in view at the end of the page`).toBe(true);
    };
    for (const zoom of ['100%', '150%']) {
        await show(800, 600, zoom, 'nvl-overlay');
        await expect(page.locator('#neconyan-workspace-rail')).toBeVisible();
        await expect(active).toHaveAttribute('data-bk-page-index', '0');
        await settleReader(0, `${zoom}, page 1`);
        await expect.poll(async () => (await compactReport()).faces, `${zoom}: a pictured character is visible`).toBeGreaterThan(0);
        await expect.poll(async () => (await compactReport()).linesReadable, `${zoom}: story words are laid out at the top of page 1`).toBeGreaterThan(0);
        const compact = await compactReport();
        expect(compact.media, `${zoom}, 800x600: the compact desktop query matches`).toBe(true);
        expect(compact.manuscriptMinWidth, `${zoom}: the story panel has no width floor`).toBe(0);
        expect(compact.manuscriptOverflow, `${zoom}: the story panel does not clip its controls`).toBe('visible');
        expect(compact.pagerDisplay, `${zoom}: the pager is the column that fits`).toBe('flex');
        expect(compact.pageHeight, `${zoom}: the story page has a readable height`).toBeGreaterThanOrEqual(120);
        expect(compact.pageScrollHeight, `${zoom}: the page continues past its first screenful`).toBeGreaterThan(compact.pageHeight);
        expect(Math.abs(compact.pageHeight - compact.trackHeight), `${zoom}: the page fills its track`).toBeLessThanOrEqual(1);
        expect(compact.pageBottom, `${zoom}: the page ends above the pager bar, without overlap`).toBeLessThanOrEqual(compact.pagerBarTop + 1);
        expect(compact.ruling, `${zoom}: the folded ruling page has a ruling`).not.toBeNull();
        expect(compact.ruling.whole, `${zoom}: the folded ruling stands whole inside the page`).toBe(true);
        expect(compact.ruling.wide, `${zoom}: the folded ruling fits across the page`).toBe(true);
        expect(compact.rollWhiteSpace, `${zoom}: a folded ruling can wrap its result`).toBe('normal');
        expect(compact.linesReadable, `${zoom}: story words are readable at the top of page 1`).toBeGreaterThan(0);
        expect(compact.linesTotal, `${zoom}: the first page holds more lines than its first screenful`).toBeGreaterThan(compact.linesReadable);
        expect(compact.facesCovered, `${zoom}: no face is covered by the story, notice or pager`).toBe(0);
        expect(compact.leftHeight, `${zoom}: secondary controls extend below the first-screen stage`).toBeGreaterThan(compact.stageHeight);
        expect(compact.stageHeight, `${zoom}: the stage stays the height of the first screen`).toBeLessThanOrEqual(compact.scrollClient + 1);
        expect(compact.scrollContent, `${zoom}: the outer table scrolls to the controls and sheet`).toBeGreaterThan(compact.scrollClient);
        expect(compact.readerButtons, `${zoom}: the reader controls are present below the page`).toBeGreaterThan(0);
        expect(compact.scrollTop, `${zoom}: the table starts at the top of the outer scroll`).toBe(0);
        // The end of the first page is reachable by scrolling the page itself.
        await checkPageEnd(0, zoom);
        await active.evaluate(node => { node.scrollTo(0, 0); });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const view = await left.locator('.bk-stage').boundingBox();
        const wheelAt = { x: view.x + view.width * 0.9, y: view.y + view.height * 0.25 };
        const scroller = page.locator(`${ROOT} .bk-scroll`);
        const nextFullyInView = async () => {
            const box = await next.boundingBox();
            const viewport = page.viewportSize();
            return Boolean(box && viewport && box.x >= 0 && box.y >= 0
                && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
        };
        const revealNext = async label => {
            if (await hit(next) === '' && await nextFullyInView()) return;
            const before = await scroller.evaluate(node => node.scrollTop);
            await page.mouse.move(wheelAt.x, wheelAt.y);
            for (let step = 0; step < 30; step++) {
                await page.mouse.wheel(0, 40);
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                if (await hit(next) === '' && await nextFullyInView()) break;
            }
            const after = await scroller.evaluate(node => node.scrollTop);
            expect(after, `${zoom}, ${label}: real outer scrolling brings Next into view`).toBeGreaterThan(before);
            expect(await hit(next), `${zoom}, ${label}: Next takes the pointer`).toBe('');
            expect(await nextFullyInView(), `${zoom}, ${label}: Next is fully inside the viewport`).toBe(true);
        };
        await revealNext('before scrolling');
        for (let step = 1; step <= 2; step++) {
            await page.mouse.move(wheelAt.x, wheelAt.y);
            await page.mouse.wheel(0, 160);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            for (const [name, button] of [['Next', next], ['Previous', previous]]) {
                const result = await hit(button);
                expect(result === '' || result === 'off-screen', `${zoom}, scrolled ${step}: ${name} takes the pointer`).toBe(true);
            }
        }
        const waitScrollRest = () => scroller.evaluate(node => new Promise(resolve => {
            let done = false;
            let quiet = 0;
            let last = node.scrollTop;
            const finish = () => {
                if (done) return;
                done = true;
                node.removeEventListener('scrollend', finish);
                resolve(node.scrollTop);
            };
            node.addEventListener('scrollend', finish, { once: true });
            const tick = () => {
                if (done) return;
                const now = node.scrollTop;
                if (now === last) {
                    quiet += 1;
                    if (quiet >= 6) return finish();
                } else {
                    last = now;
                    quiet = 0;
                }
                requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        }));
        // The sheet itself stays reachable below the story and its controls.
        const beforeBottom = await scroller.evaluate(node => node.scrollTop);
        await page.mouse.move(wheelAt.x, wheelAt.y);
        await page.mouse.wheel(0, 2000);
        await expect.poll(() => scroller.evaluate(node => node.scrollTop), `${zoom}, scrolled to the bottom: wheel scrolls outer table down`).toBeGreaterThan(beforeBottom);
        await waitScrollRest();
        await expect.poll(() => page.locator(`${ROOT} .bk-side.bk-sheet`).first().evaluate(node => {
            const box = node.getBoundingClientRect();
            const top = Math.max(box.top, 0), bottom = Math.min(box.bottom, innerHeight);
            const found = document.elementFromPoint(box.left + box.width / 2, (top + bottom) / 2);
            return bottom - top >= 40 && (found === node || node.contains(found));
        }), `${zoom}, scrolled to the bottom: the character sheet takes the pointer`).toBe(true);
        await scroller.evaluate(node => node.scrollTo({ top: 0, behavior: 'instant' }));
        await settle(page);
        await expect.poll(() => scroller.evaluate(node => node.scrollTop), `${zoom}: outer scroll resets cleanly to the top`).toBe(0);
        await revealNext('back at the top');
        const nextPoint = await centre(next);
        await page.mouse.click(nextPoint.x, nextPoint.y);
        await expect(active).toHaveAttribute('data-bk-page-index', '1');
        await settleReader(1, `${zoom}, page 2`);
        await expect.poll(async () => (await compactReport()).linesReadable, `${zoom}, page 2: story words are readable`).toBeGreaterThan(0);
        const pageTwo = await compactReport();
        expect(pageTwo.pageIndex, `${zoom}, page 2: page 2 stays the open page while checking its words`).toBe(1);
        expect(pageTwo.prosePresent, `${zoom}, page 2: page 2 still holds its text`).toBe(true);
        expect(pageTwo.unread, `${zoom}, page 2: page 2 has no hidden unread words`).toBe(false);
        await checkPageEnd(1, zoom);
        expect(await hit(previous), `${zoom}, page 2: Previous takes the pointer`).toBe('');
        const previousPoint = await centre(previous);
        await page.mouse.click(previousPoint.x, previousPoint.y);
        await expect(active).toHaveAttribute('data-bk-page-index', '0');
        await settleReader(0, `${zoom}, back on page 1`);
        await screenshot(page, info, `nvl-short-desktop-${parseInt(zoom)}`);
        const reader = left.locator('.bk-reader button:not([hidden])').first();
        await reader.scrollIntoViewIfNeeded();
        await expect.poll(() => reader.evaluate(node => {
            const box = node.getBoundingClientRect();
            const x = box.left + box.width / 2, y = box.top + box.height / 2;
            const found = document.elementFromPoint(x, y);
            return y >= 0 && y < innerHeight && box.width >= 40 && (found === node || node.contains(found));
        }), `${zoom}: the reader controls are reachable by scrolling the table`).toBe(true);
        await page.locator(`${ROOT} .bk-scroll`).evaluate(node => node.scrollTo(0, 0));
        await settle(page);
    }
    for (const [w, h] of [[1280, 900], [393, 852]]) {
        await show(w, h, '100%', 'nvl-overlay');
        const other = await page.evaluate(query => {
            const left = document.querySelector('#bk-root .bk-left');
            const manuscript = left.querySelector('.bk-manuscript');
            const pager = left.querySelector('.bk-story-pager');
            const roll = left.querySelector('.bk-roll-sum');
            return {
                media: matchMedia(query).matches,
                overflow: getComputedStyle(manuscript).overflowY,
                pagerDisplay: getComputedStyle(pager).display,
                rollWhiteSpace: roll ? getComputedStyle(roll).whiteSpace : null,
            };
        }, COMPACT_NVL);
        expect(other.media, `${w}x${h}: the compact desktop query does not match`).toBe(false);
        expect(other.rollWhiteSpace, `${w}x${h}: a folded ruling keeps its single line`).not.toBe('normal');
        if (w === 1280) {
            expect(other.overflow, '1280x900: the normal desktop story keeps its own scroller').toBe('auto');
            expect(other.pagerDisplay, '1280x900: the normal desktop pager keeps its grid').toBe('grid');
        }
    }
});

test('a context bubble and an aside keep both faces whole on a standing stage phone', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page, show } = await openTurn(app, 'kamige', false, false, null, false, 'both');
    await show(393, 852, '150%', 'standing-stage');
    const active = page.locator(`${ROOT} .bk-page[data-bk-active="true"]`);
    const next = page.locator(`${ROOT} .bk-left .bk-pager-next`);
    const previous = page.locator(`${ROOT} .bk-left .bk-pager-prev`);
    const aside = active.locator('.bk-aside-box');
    const context = active.locator('.bk-bubble--context');

    let found = false;
    for (let turned = 0; turned < 80 && !found; turned++) {
        await settle(page);
        found = await active.evaluate(node => Boolean(node.querySelector('.bk-aside-box') && node.querySelector('.bk-bubble--context')));
        if (found || !await next.isEnabled()) break;
        await next.tap();
    }
    expect(found, 'a page shows the context bubble and the aside together').toBe(true);
    await expect(aside).toBeVisible();
    await expect(context).toBeVisible();

    const faceReport = () => page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        const active = root.querySelector('.bk-page[data-bk-active="true"]');
        const aside = active?.querySelector('.bk-aside-box');
        const context = active?.querySelector('.bk-bubble--context');
        const stage = root.querySelector('.bk-stage');
        const rect = node => {
            const box = node.getBoundingClientRect();
            return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
        };
        const stageBox = rect(stage);
        const asideBox = aside ? rect(aside) : null;
        const contextBox = context ? rect(context) : null;
        const overlaps = (a, b) => Boolean(a && b)
            && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        const faces = [...root.querySelectorAll('.bk-stage-actors .bk-actor-slot')].filter(slot => ['gm', 'player'].includes(slot.dataset.bkRole)
            && slot.getClientRects().length && getComputedStyle(slot).visibility !== 'hidden'
            && Number(getComputedStyle(slot).opacity) > 0.2 && slot.querySelector('img')?.naturalWidth && !slot.dataset.bkInitials).map(slot => {
            const image = slot.querySelector('img');
            const img = rect(image);
            const slotBox = slot.getBoundingClientRect();
            const px = name => Number.parseFloat(slot.style.getPropertyValue(name)) || 0;
            const x = px('--bk-head-x'), y = px('--bk-head-y'), size = px('--bk-head-s');
            const guessed = !String(image.getAttribute('src') || '').includes('/img/boxes-and-kitties/core/');
            const wide = guessed ? 0.375 : 0.3;
            const tall = guessed ? 1.25 : 0.85;
            const face = {
                left: slotBox.left + x - size * wide,
                right: slotBox.left + x + size * wide,
                top: slotBox.top + y,
                bottom: slotBox.top + y + size * tall,
            };
            return {
                role: slot.dataset.bkRole,
                dimmed: slot.dataset.bkDimmed === 'true',
                face,
                insideArt: face.left >= img.left - 1 && face.right <= img.right + 1
                    && face.top >= img.top - 1 && face.bottom <= img.bottom + 1,
                inStage: face.left >= stageBox.left - 1 && face.right <= stageBox.right + 1
                    && face.top >= stageBox.top - 1 && face.bottom <= stageBox.bottom + 1,
                asideOverlap: overlaps(face, asideBox),
                contextOverlap: overlaps(face, contextBox),
            };
        });
        return { aside: asideBox, context: contextBox, faces };
    });

    const checkFaces = async label => {
        const report = await faceReport();
        expect(report.aside, `${label}: the aside is drawn`).not.toBeNull();
        expect(report.context, `${label}: the context bubble is drawn`).not.toBeNull();
        expect(report.faces.map(face => face.role).sort(), `${label}: both the Game Master and the Persona stand on the stage`).toEqual(['gm', 'player']);
        expect(report.faces.find(face => face.role === 'player').dimmed, `${label}: the listening Persona is dimmed, not hidden`).toBe(true);
        for (const { role, face, insideArt, inStage, asideOverlap, contextOverlap } of report.faces) {
            expect(insideArt, `${label}, ${role}: the face box lies on the rendered sprite`).toBe(true);
            expect(inStage, `${label}, ${role}: the face box lies inside the stage`).toBe(true);
            expect(asideOverlap, `${label}, ${role}: the aside hides no part of the face`).toBe(false);
            expect(contextOverlap, `${label}, ${role}: the context bubble hides no part of the face`).toBe(false);
            expect(face.bottom, `${label}, ${role}: the whole face stands above the aside`).toBeLessThanOrEqual(report.aside.top - 2);
        }
        return report;
    };

    const report = await checkFaces('first page');
    const paintedShare = async ({ role, face }) => {
        const image = page.locator(`${ROOT} .bk-stage-actors .bk-actor-slot[data-bk-role="${role}"] img`);
        const viewport = page.viewportSize();
        const x = Math.max(0, Math.floor(face.left));
        const y = Math.max(0, Math.floor(face.top));
        const right = Math.min(viewport.width, Math.ceil(face.right));
        const bottom = Math.min(viewport.height, Math.ceil(face.bottom));
        const clip = { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
        const shot = async () => PNG.sync.read(await page.screenshot({ clip, scale: 'css', animations: 'disabled' })).data;
        const shown = await shot();
        await image.evaluate(node => { node.style.visibility = 'hidden'; });
        let gone;
        try {
            gone = await shot();
        } finally {
            await image.evaluate(node => { node.style.visibility = ''; });
        }
        let changed = 0;
        for (let i = 0; i < shown.length; i += 4) {
            if (Math.abs(shown[i] - gone[i]) + Math.abs(shown[i + 1] - gone[i + 1]) + Math.abs(shown[i + 2] - gone[i + 2]) > 24) changed++;
        }
        return changed / (shown.length / 4);
    };
    for (const face of report.faces) {
        expect(await paintedShare(face), `${face.role}: the face is painted where the test measures it`).toBeGreaterThan(0.08);
    }
    await screenshot(page, info, 'faces-clear-context-aside-standing-stage-150');

    // Turn away and back: the same faces stay clear after the page is built again.
    const index = await active.getAttribute('data-bk-page-index');
    await expect(previous).toBeEnabled();
    await previous.tap();
    await expect(active).not.toHaveAttribute('data-bk-page-index', index);
    await settle(page);
    await next.tap();
    await expect(active).toHaveAttribute('data-bk-page-index', index);
    await settle(page);
    await expect(aside).toBeVisible();
    await expect(context).toBeVisible();
    await checkFaces('after turning back');
});
