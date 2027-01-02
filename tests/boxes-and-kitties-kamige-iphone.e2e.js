/* global Node, document, getComputedStyle, window */
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { trackNavigationErrors } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToChoice, goToChoicesPage, goToSetupStep, openBuilderTab, openWebKitAccount, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, expectWrittenEnding, follow, openKamige, playOne, settled, showEvidence } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { player } from './boxes-and-kitties-kamige-reader.js';
import { open as openTelling, playToLastCard } from './boxes-and-kitties-kamige-tellings.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

// A kamige as an iPhone in Safari shows it, once in WebKit on Linux and once in Chromium dressed as an iPhone.
// Neither is a real iPhone, so what passes here is inferred for one. Later points are written into the account, not played up to.

// One after another, and one that fails does not stop the rest.
test.describe.configure({ mode: 'default' });

/** The page between Safari's address bar and toolbar, and what is left of it above the keyboard: both assumed, not measured on a phone. */
const VIEWPORT = { width: 393, height: 660 };
const ABOVE_KEYBOARD = 400;

const { 'kneading-you': BAKERY, 'twelve-for-supper': SUPPER } = bundledKamige().entries;
const TOBY = 'tobias-toby-penhallow';
const CHOICES = `${ROOT} .bk-page--choices`;
const ACTIVE_CHOICES = `${CHOICES}[data-bk-active="true"]`;
const OPEN_PAGE = `${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`;
const ANSWER = `${CHOICES} .bk-plaque-plain[data-bk-kind="decision"]:not([disabled])`;
const HUSH = '#nn-update-toast, #toast-container { display: none; } * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }';

const rootOf = app => featureRoot(path.join(app.dataRoot, 'default-user'));
const meta = page => page.locator(`${ROOT} .bk-topbar-meta`).first();
const tap = (page, locator) => press(page, locator, true);

/** The iPhone's own rules and the quiet page are lost with every load. */
async function dress(page) {
    await page.addStyleTag({ content: HUSH });
    await applyIOSOnlyCss(page);
    await settle(page);
}

/** Each page's errors, heard from before its first load. What WebKit cancels when a page is left is not one. */
const heard = new WeakMap();
const listen = page => heard.set(page, trackNavigationErrors(page));

const PASSES = {
    'real WebKit': async app => {
        const { browser, page } = await openWebKitAccount(app, { phone: true, viewport: VIEWPORT, beforeLoad: listen });
        return { page, close: () => browser.close() };
    },
    'the iPhone emulation': async app => {
        const account = await app.account({
            phone: true,
            seedConversation: false,
            activeConnection: false,
            configureSettings: saved => {
                saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
            },
            contextOptions: { ...IPHONE_SAFARI_CONTEXT, viewport: VIEWPORT },
        });
        await installIPhoneSafari(account.context);
        account.context.on('page', listen);
        const page = await account.open({ workspace: false, timeout: 30000 });
        await dress(page);
        return { page, close: async () => {} };
    },
};

/** Loads an address of the mode and waits for what it shows. */
async function visit(page, query, shown) {
    await heard.get(page).navigate(() => page.goto(new URL(`/?neconyanView=kamige-maker${query}`, page.url()).href));
    await expect(page.locator(`${ROOT} ${shown}`)).toBeVisible({ timeout: 60000 });
    await dress(page);
}

/** The open game's place in the account, for the steps that are written and not played. */
async function liveId(page) {
    const overview = await page.request.get(new URL('/api/boxes-and-kitties/overview?kind=kamige', page.url()).href);
    return (await overview.json()).active[0].id;
}

async function openGame(page, id) {
    await visit(page, `&campaign=${id}`, '.bk-table-view');
    await settled(page);
    await closeStageCard(page, true);
}

/** Plays the open game on in the account until `until` is true, then shows it. */
async function jump(app, page, npc, until) {
    const id = await liveId(page);
    const run = openTelling(rootOf(app), id);
    playKamige(run, player(run.world, { npc }), { solve: true, tell: false, until: state => state.phase === 'awaiting-choice' && until(state, run.world) });
    expect(run.state.status).toBe('active');
    await openGame(page, id);
}

/**
 * Scrolls a thing into view as a finger would and says what still keeps a player from it: the edge of the
 * screen, the keyboard, or something lying over it. Resolves to '' when all is well.
 */
async function keptFrom(page, locator, { button = true } = {}) {
    await locator.scrollIntoViewIfNeeded();
    await settle(page);
    const look = () => locator.evaluate((node, isButton) => {
        const words = node.textContent.trim().slice(0, 40) || node.className;
        const box = node.getBoundingClientRect();
        const floor = Math.min(window.innerHeight, window.visualViewport.height);
        if (!box.width || !box.height) return `${words} is not drawn`;
        if (box.left < -1 || box.right > window.innerWidth + 1) return `${words} runs off the side`;
        if (box.top < -1 || box.bottom > floor + 1) return `${words} ends at ${Math.round(box.bottom)} of ${floor}`;
        if (isButton && box.height < 43.5) return `${words} is only ${Math.round(box.height)} high`;
        for (const y of [box.top + 6, box.top + box.height / 2, box.bottom - 6]) {
            const hit = document.elementFromPoint(box.left + box.width / 2, y);
            if (!hit || !(node.contains(hit) || (!isButton && hit.contains(node)))) return `${words} lies under ${hit?.className || 'nothing'}`;
        }
        return '';
    }, button);
    if (!await look()) return '';
    // WebKit leaves a thing where it is once any of it is in sight, also under a sticky bar: scroll on, as a finger would.
    await locator.evaluate(node => {
        let list = node.parentElement;
        while (list && !(/auto|scroll/.test(getComputedStyle(list).overflowY) && list.scrollHeight > list.clientHeight)) list = list.parentElement;
        if (!list) return;
        const [box, frame] = [node.getBoundingClientRect(), list.getBoundingClientRect()];
        const top = Math.max(frame.top, 0);
        const floor = Math.min(frame.bottom, window.visualViewport.height);
        const x = box.left + box.width / 2;
        const bar = [...list.querySelectorAll('*')].map(item => ({ item, style: getComputedStyle(item), rect: item.getBoundingClientRect() })).find(({ item, style, rect }) =>
            item !== node && !item.contains(node) && (style.position === 'sticky' || style.position === 'fixed')
            && rect.width > 0 && rect.height > 0 && rect.left <= x && rect.right >= x
            && rect.top > top && rect.top < floor && rect.bottom >= floor - 2);
        const usable = bar ? bar.rect.top : floor;
        list.scrollTop += (box.top + box.bottom - top - usable) / 2;
    });
    await settle(page);
    return look();
}

async function allInReach(page, locator) {
    const count = await locator.count();
    expect(count).toBeGreaterThan(0);
    for (let at = 0; at < count; at += 1) {
        const item = locator.nth(at);
        if (await item.evaluate(node => Boolean(node.closest('.bk-page')))) await goToChoice(page, item, true);
        expect(await keptFrom(page, item)).toBe('');
    }
}

/** Scrolls the open page to its end: its last words stand above the tabs. */
async function lastLineClear(page) {
    const problem = await page.locator(OPEN_PAGE).evaluate(node => {
        node.scrollTop = node.scrollHeight;
        const walker = document.createTreeWalker(node, window.NodeFilter.SHOW_TEXT);
        let last = null;
        while (walker.nextNode()) {
            const shown = walker.currentNode.textContent.trim() && walker.currentNode.parentElement.getClientRects().length;
            if (shown && !walker.currentNode.parentElement.closest('button, [aria-hidden="true"], .sr-only')) last = walker.currentNode;
        }
        if (!last) return 'the page has no words';
        const range = document.createRange();
        range.selectNodeContents(last);
        const line = [...range.getClientRects()].at(-1);
        const tabs = document.querySelector('#bk-root .bk-table-view > .bk-tabs').getBoundingClientRect();
        const floor = Math.min(tabs.top, node.getBoundingClientRect().bottom, window.innerHeight);
        return line.bottom <= floor + 1 ? '' : `'${last.textContent.trim().slice(0, 40)}' ends at ${Math.round(line.bottom)} of ${Math.round(floor)}`;
    });
    expect(problem).toBe('');
}

/** Raises or lowers the keyboard: on an iPhone it shrinks the visual viewport and leaves the page as it was. */
const keyboard = (page, height) => page.evaluate(visible => {
    if (visible) Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => visible });
    else delete window.visualViewport.height;
    window.visualViewport.dispatchEvent(new window.Event('resize'));
}, height);

const topDialog = page => page.locator('dialog.popup[open]').last();
const answerDialog = (page, name) => tap(page, topDialog(page).getByRole('button', { name, exact: true }));

async function openMenu(page, item) {
    await tap(page, page.locator(`${ROOT} .bk-menu-button`));
    const entry = page.locator(`${ROOT} ${item}`);
    expect(await keptFrom(page, entry)).toBe('');
    await tap(page, entry);
}

async function readSaveAndLoad(app, page, show) {
    await beginStory(page, BAKERY.scenario.title, true);
    await closeStageCard(page, true);
    await allInReach(page, page.locator(`${ROOT} .bk-table-view > .bk-tabs .bk-tab:visible`));
    await allInReach(page, page.locator(`${ROOT} .bk-reader-btn:visible`));
    await lastLineClear(page);
    await show('first-page');

    const before = await page.locator(OPEN_PAGE).innerText();
    const next = page.locator(`${ROOT} .bk-pager-next`);
    expect(await keptFrom(page, next)).toBe('');
    await tap(page, next);
    await expect(page.locator(OPEN_PAGE)).not.toHaveText(before, { useInnerText: true });

    // Typed words stay above the keyboard, with the button that sends them.
    await goToChoicesPage(page, true);
    const speak = page.locator(`${CHOICES} .bk-act-speak-pill`).first();
    await goToChoice(page, speak, true);
    await tap(page, speak);
    const sheet = page.locator(`${ROOT} dialog.bk-action-sheet`);
    const words = sheet.locator('#bk-free-action-input');
    await expect(words).toBeFocused();
    await keyboard(page, ABOVE_KEYBOARD);
    await expect(sheet).toHaveAttribute('data-sb-keyboard-adjusted', 'true', { timeout: 5000 });
    await words.fill('I look at the oven.');
    expect(await keptFrom(page, words)).toBe('');
    expect(await keptFrom(page, sheet.locator('.bk-free-action-submit'))).toBe('');
    await show('keyboard');
    await keyboard(page, 0);
    await tap(page, sheet.locator('.bk-action-panel:not([hidden]) .bk-free-action-cancel'));
    await expect(sheet).toHaveCount(0);

    const saved = await meta(page).textContent();
    await openMenu(page, '.bk-menu-save-once');
    const slot = page.locator('#bk-saves [data-bk-slot="1"]');
    expect(await keptFrom(page, slot)).toBe('');
    await tap(page, slot);
    const status = page.locator('#bk-saves .bk-saves-status');
    await expect(status).toHaveText('Saved. You can load it any time, even after the story ends.');
    await expect(status).toBeInViewport({ ratio: 1 });
    expect(await keptFrom(page, page.locator('#bk-saves [data-bk-slot="20"]')), 'the last slot').toBe('');
    const done = topDialog(page).getByRole('button', { name: 'Close', exact: true });
    expect(await keptFrom(page, done)).toBe('');
    await show('saves');
    await tap(page, done);

    for (let turn = 0; turn < 12 && await meta(page).textContent() === saved; turn += 1) {
        await follow(page, () => playOne(page, true, turn));
        await settled(page);
    }
    await expect(meta(page)).not.toHaveText(saved);
    await closeStageCard(page, true);
    await openMenu(page, '.bk-menu-load-save');
    await tap(page, slot);
    await expect(page.locator('#bk-load-confirm')).toContainText('Load this save?');
    await answerDialog(page, 'Load save');
    await expect(meta(page)).toHaveText(saved, { timeout: 30000 });
    await settled(page);
}

async function chooseRoute(app, page, show) {
    await beginStory(page, BAKERY.scenario.title, true);
    await jump(app, page, TOBY, (state, world) => world.sealed.kamige.chart.scenes
        .find(scene => scene.id === state.kamige.scene.id)?.kind === 'route-lock' && state.choices.offered.some(card => card.kind === 'decision'));
    await goToChoicesPage(page, true);
    await expect(page.locator(ACTIVE_CHOICES)).toContainText('This choice decides whose story you follow.');
    await expect(page.locator(ANSWER)).toHaveCount(4);
    await show('route');
    await lastLineClear(page);
    await allInReach(page, page.locator(ANSWER));
    await follow(page, async () => {
        const toby = page.locator(ANSWER).filter({ hasText: 'Toby' });
        await goToChoice(page, toby, true);
        await tap(page, toby);
    });
    await settled(page);
    await closeStageCard(page, true);
    await tap(page, page.locator(`${ROOT} .bk-tab[data-bk-tab="bonds"]`));
    await expect(page.locator(`${ROOT} .bk-bonds`)).toContainText('You are following Toby\'s story.');
}

async function breakStatement(app, page, show) {
    await beginStory(page, SUPPER.scenario.title, true);
    await jump(app, page, null, state => Boolean(state.kamige.testimony));
    await goToChoicesPage(page, true);
    const at = selector => page.locator(`${CHOICES} ${selector}`);
    const number = value => at('.bk-hearing-number').nth(value - 1);
    const choose = async locator => {
        await goToChoice(page, locator, true);
        await tap(page, locator);
    };
    const reach = async locator => {
        await goToChoice(page, locator, true);
        return keptFrom(page, locator);
    };
    await expect(at('.bk-hearing-number')).toHaveCount(5);
    await expect(at('.bk-hearing-pips')).toHaveAttribute('aria-label', 'Patience: 5 of 5');
    await allInReach(page, at('.bk-hearing-number'));
    await choose(number(4));
    for (const button of ['.bk-hearing-press', '.bk-hearing-present']) expect(await reach(at(button))).toBe('');
    await goToChoice(page, at('.bk-hearing-press'), true);
    await show('hearing');
    await follow(page, () => choose(at('.bk-hearing-press')));
    await expect(at('.bk-hearing-more')).toBeVisible();
    await expect(at('.bk-hearing-pips')).toHaveAttribute('aria-label', 'Patience: 5 of 5');

    await choose(at('.bk-hearing-present'));
    await allInReach(page, page.locator(`${ROOT} .bk-present-option`));
    // At the end of the list the last option stands clear of the buttons and of the fade above them.
    const covered = await page.locator(ACTIVE_CHOICES).evaluate(node => {
        node.scrollTop = node.scrollHeight;
        const bar = node.querySelector('.bk-present-actions');
        const fade = parseFloat(getComputedStyle(bar, '::before').height);
        return [...node.querySelectorAll('.bk-present-option')].at(-1).getBoundingClientRect().bottom - (bar.getBoundingClientRect().top - fade);
    });
    expect(covered, 'the last option under the fade').toBeLessThanOrEqual(0.5);
    // 'Present' is off until something is chosen.
    await tap(page, page.locator(`${ROOT} .bk-present-option`).first());
    await expect(page.locator(`${ROOT} .bk-present-send`)).toBeEnabled();
    for (const button of ['.bk-present-back', '.bk-present-send']) expect(await keptFrom(page, page.locator(`${ROOT} ${button}`))).toBe('');
    await show('picker');
    await tap(page, page.locator(`${ROOT} .bk-present-back`));
    await follow(page, () => showEvidence(page, true, ['fact:twelfth-place-left-handed']));
    await expect(at('.bk-hearing-broken')).toBeVisible();
    await expect(number(4)).toHaveAttribute('data-bk-broken', 'true');
    await show('broken');
}

async function actBreakRecovers(app, page, show) {
    await beginStory(page, SUPPER.scenario.title, true);
    const id = await liveId(page);
    const run = openTelling(rootOf(app), id);
    playKamige(run, player(run.world, { npc: null }), {
        solve: true,
        tell: false,
        until: state => state.phase === 'awaiting-advance',
    });
    expect(run.state.status).toBe('active');
    expect(run.state.phase).toBe('awaiting-advance');

    const requested = [];
    let aborted = false;
    await page.route('**/act-break.js*', async route => {
        requested.push(route.request().url());
        if (!aborted) {
            aborted = true;
            return route.abort('failed');
        }
        return route.continue();
    });

    await openGame(page, id);
    const error = page.locator(`${ROOT} .bk-act-break-error`);
    const retry = page.locator(`${ROOT} .bk-act-break-retry`);
    await expect(error).toBeAttached({ timeout: 30000 });
    await goToChoicesPage(page, true);
    await expect(error).toBeVisible();
    await expect(error).toContainText('The next step did not load.');
    await expect(retry).toBeVisible();
    await expect(page.locator(`${ROOT} .bk-act-break`)).toHaveCount(0);
    await show('act-break-error');

    await tap(page, retry);
    const actBreak = page.locator(`${ROOT} .bk-act-break`);
    const offers = page.locator(`${ROOT} .bk-offer`);
    await expect(actBreak).toBeAttached({ timeout: 30000 });
    await expect(offers.first()).toBeAttached({ timeout: 30000 });
    await goToChoicesPage(page, true);
    await expect(actBreak).toBeVisible();
    await expect(offers.first()).toBeVisible();
    await expect(error).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    expect(requested).toHaveLength(2);
    expect(requested[1]).not.toBe(requested[0]);
    expect(requested[1]).toMatch(/\?retry=1$/);
    await show('act-break-recovered');
}

async function reachEnding(app, page, show) {
    await beginStory(page, BAKERY.scenario.title, true);
    const id = await liveId(page);
    const ending = BAKERY.world.sealed.endings.find(entry => entry.id === 'a-very-good-reference');
    const card = playToLastCard(rootOf(app), id, BAKERY, ending.id);
    await openGame(page, id);
    await goToChoicesPage(page, true);
    const last = page.locator(`${CHOICES} .bk-plaque`).filter({ hasText: card.text }).first();
    await goToChoice(page, last, true);
    expect(await keptFrom(page, last)).toBe('');
    await tap(page, last);
    await expect(page.locator(`${ROOT} .bk-ending-title`)).toHaveText(ending.title, { timeout: 30000 });
    await expectWrittenEnding(page, ending.epilogueFacts);
    expect(await keptFrom(page, page.locator(`${ROOT} .bk-epilogue > p`).last(), { button: false }), 'the last words').toBe('');
    await show('ending');

    await visit(page, '', '.bk-hall');
    const album = page.locator(`${ROOT} .bk-album-open`);
    expect(await keptFrom(page, album)).toBe('');
    await tap(page, album);
    await expect(page.locator(`${ROOT} .bk-album-kamige[data-kamige-id="${BAKERY.scenario.id}"]`)).toContainText(ending.title);
    expect(await keptFrom(page, page.locator(`${ROOT} .bk-back`))).toBe('');
    await show('album');
}

async function playBuild(app, page, show) {
    const { id } = (await createBuild(rootOf(app), { kind: 'kamige', scenarioId: SUPPER.scenario.id, sealed: false, title: 'Supper, open' })).body.build;
    await tap(page, page.locator(`${ROOT} .bk-new-game`));
    await tap(page, page.locator(`${ROOT} .bk-scn-gallery [data-bk-scn-tab="mine"]`));
    const card = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-build-id="${id}"]`);
    await allInReach(page, card.locator('button:visible'));
    await show('build-card');
    await tap(page, card.locator('[data-bk-build-edit]'));
    await expect(page.locator(`${ROOT} .bk-bld`)).toBeVisible({ timeout: 30000 });
    await applyIOSOnlyCss(page);
    await openBuilderTab(page, 'scenes', true);
    const play = page.locator(`${ROOT} .bk-bld-primary`);
    await expect(play).toHaveText('Play');
    expect(await keptFrom(page, play)).toBe('');
    // Moving back with Shift+Tab, WebKit brings a control to the top edge, where the Maker's tabs stay.
    expect(await page.evaluate(() => {
        const tabs = document.querySelector('#bk-root .bk-bld-tabs');
        const controls = [...document.querySelectorAll('#bk-root .bk-bld :is(button, input, select, textarea, summary)')].filter(node => node.getClientRects().length && !tabs.contains(node));
        return controls.filter(node => {
            node.scrollIntoView({ block: 'start', behavior: 'instant' });
            const [bar, box] = [tabs.getBoundingClientRect(), node.getBoundingClientRect()];
            return tabs.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING && box.top < bar.bottom && box.bottom > bar.top;
        }).map(node => node.textContent.trim() || node.id || node.className);
    })).toEqual([]);
    await play.scrollIntoViewIfNeeded();
    await show('maker');
    await tap(page, play);
    await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="gm"]`)).toHaveAttribute('aria-current', 'step', { timeout: 60000 });
    await goToSetupStep(page, 'character', true);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'terms', true);
    await tap(page, page.locator('#bk-setup-accept'));
    const begin = page.locator(`${ROOT} .bk-begin`);
    expect(await keptFrom(page, begin)).toBe('');
    await tap(page, begin);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await settled(page);
    await closeStageCard(page, true);
    await lastLineClear(page);
    await goToChoicesPage(page, true);
    await allInReach(page, page.locator(`${CHOICES} :is(.bk-plaque, .bk-talk-chip):not([disabled]):visible`));
    await show('build-played');

    const turn = async () => (await (await page.request.get(new URL(`/api/boxes-and-kitties/campaigns/${await liveId(page)}`, page.url()).href)).json()).state.turn;
    const [before, shown] = [await turn(), await meta(page).textContent()];
    // Choosing whom to talk to opens the talk; what is said there moves the story.
    for (let presses = 0; presses < 4 && await turn() === before; presses += 1) await follow(page, () => playOne(page, true, presses));
    expect(await turn()).toBeGreaterThan(before);
    await expect(meta(page)).not.toHaveText(shown, { timeout: 30000 });
    await show('build-moved-on');
}

const WALKS = {
    'a kamige is opened, read, saved and loaded': readSaveAndLoad,
    'the route is chosen': chooseRoute,
    'a statement is pressed and broken': breakStatement,
    'an act break that fails to load can be tried again': actBreakRecovers,
    'the last card ends the story and the Album keeps it': reachEnding,
    'a finished build is opened in the Maker and played': playBuild,
};

for (const [pass, enter] of Object.entries(PASSES)) {
    for (const [title, steps] of Object.entries(WALKS)) {
        test(`${title}, in ${pass}`, async ({ app }, info) => {
            test.setTimeout(480000);
            const { page, close } = await enter(app);
            try {
                await openKamige(page);
                await applyIOSOnlyCss(page);
                await steps(app, page, name => screenshot(page, info, `iphone-${name}-${pass === 'real WebKit' ? 'webkit' : 'emulation'}`));
                expect(heard.get(page).errors).toEqual([]);
            } finally {
                await close();
            }
        });
    }
}
