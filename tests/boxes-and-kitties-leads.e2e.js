/* global document, innerWidth, window */
import path from 'node:path';
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, goToChoice, goToChoicesPage, openAccount, openMode, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { buildPuzzles } from '../src/boxes-and-kitties/worldgen/puzzles.js';

// A found lead seeded from the test process, played through the real table: the Leads list in the
// Journal, a free Nudge, a priced Pointer that needs a second press, the route cards beside the
// choices, the wrong item and the right one shown to the holder, the solved stamp and a clue tied
// to the lead.
const LEAD = 'pz-e2e';
const OTHER = 'pz-e2f';
const HOOK = { key: 'hook-1', name: 'Iron hook', tags: ['tool'], damaged: false };

function errorsOf(page) {
    const errors = [];
    page.on('pageerror', error => errors.push(String(error?.message || error)));
    return errors;
}

const campaignRoot = app => featureRoot(path.join(app.dataRoot, 'default-user'));

function onlyCampaign(app) {
    const ids = fs.readdirSync(campaignsDir(campaignRoot(app)), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
    expect(ids).toHaveLength(1);
    return ids[0];
}

const stored = app => loadCampaign(campaignRoot(app), onlyCampaign(app));

// One stock lead of a pattern, renamed so it cannot meet the campaign's own leads.
function stockLead(world, pattern, act, id) {
    const { puzzles, errors } = buildPuzzles(world.sealed, { words: [{ pattern, act }], count: 1 });
    expect(errors).toEqual([]);
    return JSON.parse(JSON.stringify(puzzles[0]).replaceAll('pz-1', id));
}

async function reopenTable(page, phone) {
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);
}

// The hero has found a fetch-and-show lead, picked up its key and stands before its holder.
async function seedLead(app, page, phone) {
    await waitForChoices(page);
    const root = campaignRoot(app);
    const id = onlyCampaign(app);
    const loaded = loadCampaign(root, id);
    expect(loaded.state.adventure, 'new campaigns play with the adventure rules').toBeTruthy();
    const world = readWorld(loaded.dir);
    const act = loaded.state.act || 1;
    const def = stockLead(world, 'fetch-and-show', act, LEAD);
    const other = stockLead(world, 'password', act, OTHER);
    const holder = world.sealed.cast.find(member => member.id === def.holder.npc);
    expect(holder, 'the lead has a holder in the cast').toBeTruthy();
    const turn = loaded.state.turn;
    await commitEvents(root, id, loaded.state, [
        { type: 'puzzle.authored', turn, data: { puzzle: def, source: 'world' } },
        { type: 'puzzle.authored', turn, data: { puzzle: other, source: 'world' } },
        { type: 'puzzle.found', turn, data: { id: LEAD, turn } },
        { type: 'puzzle.found', turn, data: { id: OTHER, turn } },
        { type: 'effects.applied', turn, data: { effects: [
            { type: 'item.add', item: { key: def.items[0].key, name: def.items[0].name, tags: ['key'], kind: 'key' } },
            { type: 'item.add', item: HOOK },
            { type: 'supplies', value: 3 },
        ] } },
        { type: 'puzzle.advanced', turn, data: { id: LEAD, step: 's1', by: 'arrive', solved: false, turn } },
        { type: 'scene.updated', turn, data: { scene: { ...loaded.state.scene, location: holder.location, npcsPresent: [holder.id] } } },
    ], { campaign: loaded.campaign });
    await reopenTable(page, phone);
    return { def, holder };
}

async function openLeads(page, phone) {
    if (phone) {
        await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='journal']`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'journal');
    }
    const tab = page.locator(`${ROOT} .bk-log-tab[data-bk-log-tab='leads']`);
    await tab.scrollIntoViewIfNeeded();
    if (await tab.getAttribute('aria-selected') !== 'true') await press(page, tab, phone);
    await expect(page.locator(`${ROOT} .bk-leads .bk-lead`).first()).toBeVisible({ timeout: 15000 });
}

async function openItems(page, phone) {
    if (!phone) return;
    await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='items']`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'items');
}

async function toStory(page, phone) {
    if (!phone) return;
    await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='story']`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'story');
}

// Every tap target inside the lead is a full 44 px and nothing scrolls sideways.
async function expectLeadTargets(page) {
    const boxes = await page.evaluate(root => [...document.querySelectorAll(`${root} .bk-lead summary, ${root} .bk-lead-ask-btn, ${root} .bk-lead-clue`)]
        .filter(node => node.getClientRects().length)
        .map(node => { const box = node.getBoundingClientRect(); return { name: node.className || node.localName, height: box.height, right: box.right }; }), ROOT);
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) expect(box.height, `${box.name} height`).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)).toBe(false);
}

async function showItem(page, phone, key, holderName) {
    await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='${key}']`), phone);
    await press(page, page.locator(`${ROOT} .bk-bag-verb[data-bk-verb='show']`), phone);
    await press(page, page.locator(`${ROOT} .bk-bag-chip`, { hasText: holderName }), phone);
}

function clueFor(def) {
    return {
        schema: 'bk.prop/1',
        id: 'prop-e2e-clue',
        kind: 'clue',
        skin: 'paper',
        anchor: 'stage',
        title: `A note about ${def.items[0].name}`,
        blocks: [{ tag: 'p', text: `Someone has scrawled <em>${def.title}</em> across the back.` }],
        sourceId: LEAD,
    };
}

// Puts a clue tied to the lead into every campaign read and live update, as a narrated turn would.
async function injectClue(page, prop) {
    await page.route(url => /\/campaigns\/[^/]+$/.test(url.pathname), async route => {
        if (route.request().method() !== 'GET') return route.continue().catch(() => {});
        const response = await route.fetch();
        const json = await response.json().catch(() => null);
        if (!json?.state) return route.fulfill({ response });
        if (json.state.opening) json.state.opening.prop = prop;
        if (json.state.turns?.length) json.state.turns.at(-1).prop = prop;
        return route.fulfill({ response, json });
    });
    await page.evaluate(clue => {
        const add = window.EventSource.prototype.addEventListener;
        window.EventSource.prototype.addEventListener = function (name, fn, opts) {
            if (name !== 'state' || typeof fn !== 'function') return add.call(this, name, fn, opts);
            return add.call(this, name, event => {
                try {
                    const data = JSON.parse(event.data);
                    const state = data?.view?.state;
                    if (state?.opening) state.opening.prop = clue;
                    if (state?.turns?.length) state.turns.at(-1).prop = clue;
                    return fn(new window.MessageEvent('state', { data: JSON.stringify(data), lastEventId: event.lastEventId }));
                } catch {
                    return fn(event);
                }
            }, opts);
        };
    }, prop);
}

async function playLead(app, info, phone) {
    const device = phone ? 'phone' : 'desktop';
    const { page } = await openAccount(app, { phone });
    const errors = errorsOf(page);
    const hintPosts = [];
    page.on('request', request => { if (request.method() === 'POST' && /\/hint$/.test(new URL(request.url()).pathname)) hintPosts.push(request.url()); });
    await openMode(page);
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
    const { def, holder } = await seedLead(app, page, phone);
    const lead = page.locator(`${ROOT} .bk-lead[data-bk-lead='${LEAD}']`);
    const ask = lead.locator('.bk-lead-ask-btn');
    const price = lead.locator('.bk-lead-price');

    // The Journal's Leads list: both found leads, folded to their titles.
    await openLeads(page, phone);
    await expect(page.locator(`${ROOT} .bk-leads .bk-lead`)).toHaveCount(2);
    for (const id of [LEAD, OTHER]) {
        const summary = page.locator(`${ROOT} .bk-lead[data-bk-lead='${id}'] summary`);
        if (await summary.locator('..').evaluate(node => node.open)) await press(page, summary, phone);
    }
    await expect(page.locator(`${ROOT} .bk-lead[open]`)).toHaveCount(0);
    await expectLeadTargets(page);
    await screenshot(page, info, `leads-${device}-journal-list`);

    // One lead opened: goal, the step already done, and the free Nudge on offer.
    await press(page, lead.locator('summary'), phone);
    await expect(lead).toHaveAttribute('open', '');
    await expect(lead.locator('.bk-lead-title')).toHaveText(def.title);
    await expect(lead.locator('.bk-lead-goal')).toHaveText(def.goal);
    await expect(lead.locator('.bk-lead-done li')).toHaveText([def.steps[0].reveal]);
    await expect(price).toHaveText('Nudge: free');
    await expectLeadTargets(page);
    await lead.scrollIntoViewIfNeeded();
    await screenshot(page, info, `leads-${device}-lead-opened`);

    // A free hint shows on one press.
    await press(page, ask, phone);
    await expect(lead.locator('.bk-lead-hints li')).toHaveCount(1, { timeout: 15000 });
    await expect(lead.locator('.bk-lead-hints li').first()).toHaveText(`Nudge${def.hints[1][0]}`);
    expect(hintPosts).toHaveLength(1);

    // The Pointer shows its price first, and the first press only asks to confirm.
    await expect(price).toHaveText('Pointer: costs 1 Resolve');
    const resolveBefore = (await stored(app)).state.sheet.resolve.now;
    const restHeight = (await lead.boundingBox()).height;
    await press(page, ask, phone);
    await expect(ask).toHaveAttribute('data-bk-confirm', 'true');
    // The phone drawer is anchored at the bottom, so a lead that grew here would slide under the finger.
    expect((await lead.boundingBox()).height, 'the confirm state keeps the lead the same height').toBe(restHeight);
    await expect(ask).toHaveText('Press again to pay');
    await expect(price).toHaveText('Pointer: costs 1 Resolve');
    await page.waitForTimeout(300);
    expect(hintPosts, 'nothing is paid on the first press').toHaveLength(1);
    await expectLeadTargets(page);
    await screenshot(page, info, `leads-${device}-hint-confirm`);

    // A tap elsewhere cancels; the second press of a fresh confirm pays.
    await press(page, lead.locator('.bk-lead-goal'), phone);
    await expect(ask).not.toHaveAttribute('data-bk-confirm', 'true');
    await press(page, ask, phone);
    await expect(ask).toHaveAttribute('data-bk-confirm', 'true');
    await press(page, ask, phone);
    await expect(lead.locator('.bk-lead-hints li')).toHaveCount(2, { timeout: 15000 });
    await expect(lead.locator('.bk-lead-hints li').nth(1)).toHaveText(`Pointer${def.hints[1][1]}`);
    expect(hintPosts).toHaveLength(2);
    expect((await stored(app)).state.sheet.resolve.now).toBe(resolveBefore - 1);
    await expect(price).toHaveText('Answer: costs 2 Resolve');
    await lead.scrollIntoViewIfNeeded();
    await screenshot(page, info, `leads-${device}-hint-revealed`);

    // Buying a hint re-sealed the table: the lead's two other ways past its lock sit beside the choices.
    await toStory(page, phone);
    await goToChoicesPage(page, phone);
    // Phone choices may spread over several pages, so turn to each route card before measuring it.
    const skill = page.locator(`${ROOT} .bk-plaque[data-bk-lead="skill"]`);
    const costly = page.locator(`${ROOT} .bk-plaque[data-bk-lead="costly"]`);
    await expect(skill).toBeAttached({ timeout: 15000 });
    await expect(costly).toBeAttached({ timeout: 15000 });
    await expect(skill.locator('.bk-plaque-text')).toHaveText(def.routes.skill.text);
    await expect(costly.locator('.bk-plaque-text')).toHaveText(def.routes.costly.text);
    await expect(skill.locator('.bk-lead-tag')).toHaveText('Lead');
    await expect(skill.locator('.bk-odds-formula')).toHaveText(/^Roll \d+ or under on d100$/);
    await expect(costly.locator('.bk-lead-tag')).toHaveText('Lead');
    await expect(costly.locator('.bk-odds-exact')).toHaveText('Costs 2 Supplies and Doom +1');
    await expect(costly.locator('.bk-odds-formula')).toHaveCount(0);
    for (const card of [skill, costly]) {
        await goToChoice(page, card, phone);
        const box = await card.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth) + 0.5);
    }
    await goToChoice(page, skill, phone);
    await screenshot(page, info, `leads-${device}-route-cards`);

    // The wrong item earns a refusal and moves nothing.
    await openItems(page, phone);
    if (!phone) await page.locator(`${ROOT} .bk-bag`).scrollIntoViewIfNeeded();
    await showItem(page, phone, HOOK.key, holder.name);
    const notice = page.locator(`${ROOT} .bk-bag-notice`);
    await expect(notice).toHaveAttribute('data-bk-tone', 'refused', { timeout: 15000 });
    await expect(notice).not.toHaveText('');
    expect((await stored(app)).state.adventure.puzzles[LEAD].steps.s2).toBeFalsy();

    // The right item shown to the holder solves the lead, with the server's own line.
    await showItem(page, phone, def.items[0].key, holder.name);
    await expect(notice).toHaveAttribute('data-bk-tone', 'lead', { timeout: 15000 });
    await expect(notice).toContainText(def.steps[1].reveal);
    expect((await stored(app)).state.adventure.puzzles[LEAD].status).toBe('solved');
    await screenshot(page, info, `leads-${device}-item-solved`);

    // The solved lead: stamped, no hint to buy; its route cards are gone.
    await openLeads(page, phone);
    await expect(lead).toHaveAttribute('data-bk-solved', 'true', { timeout: 15000 });
    await expect(lead.locator('.bk-lead-solved')).toHaveText('Solved');
    await expect(lead.locator('.bk-lead-ask')).toHaveCount(0);
    await expect(lead.locator('.bk-lead-done li')).toHaveCount(2);
    await lead.scrollIntoViewIfNeeded();
    await screenshot(page, info, `leads-${device}-solved`);
    await toStory(page, phone);
    for (const text of [def.routes.skill.text, def.routes.costly.text]) {
        await expect(page.locator(`${ROOT} .bk-plaque`, { hasText: text })).toHaveCount(0);
    }
    expect(((await stored(app)).state.choices.leads || []).some(card => card.lead.id === LEAD), 'the solved lead offers no route').toBe(false);

    // A clue tied to the lead opens it in the Journal, and the lead offers the clue back.
    await injectClue(page, clueFor(def));
    await reopenTable(page, phone);
    const inspect = page.locator(`${ROOT} .bk-prop-inspect-btn`);
    await expect(inspect).toBeVisible({ timeout: 15000 });
    await press(page, inspect, phone);
    const openLead = page.locator(`${ROOT} .bk-prop-drawer .bk-prop-lead-btn`);
    await expect(openLead).toHaveText('Open lead');
    const leadBox = await openLead.boundingBox();
    expect(leadBox.height).toBeGreaterThanOrEqual(44);
    await screenshot(page, info, `leads-${device}-clue-linked`);
    await press(page, openLead, phone);
    await expect(page.locator(`${ROOT} .bk-prop-drawer`)).toHaveCount(0);
    if (phone) await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'journal');
    await expect(lead).toHaveAttribute('open', '');
    await expect(lead.locator('summary')).toBeFocused();
    await expect(lead.locator('summary')).toBeInViewport();
    await expect(lead.locator('.bk-lead-goal')).toBeInViewport();
    await expect(lead.locator('.bk-lead-clue')).toHaveText('Inspect clue');
    await expect(page.locator(`${ROOT} .bk-lead[data-bk-lead='${OTHER}'] .bk-lead-clue`)).toHaveCount(0);
    await expectLeadTargets(page);
    await screenshot(page, info, `leads-${device}-clue-lead`);
    await press(page, lead.locator('.bk-lead-clue'), phone);
    await expect(page.locator(`${ROOT} .bk-prop-drawer`)).toBeVisible();
    expect(errors).toEqual([]);
}

test.describe('Boxes & Kitties leads and hints', () => {
    test('Chromium phone: a lead from the Journal to solved, with a priced hint confirmed by a second tap', async ({ app }, info) => {
        test.setTimeout(300000);
        await playLead(app, info, true);
    });

    test('Chromium desktop: a lead from the Journal to solved, with a priced hint confirmed by a second click', async ({ app }, info) => {
        test.setTimeout(300000);
        await playLead(app, info, false);
    });
});
