/* global document, getComputedStyle, innerHeight, innerWidth, requestAnimationFrame, window */
import path from 'node:path';
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, goToChoice, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, openMode, openStudioTab, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { buildPuzzles } from '../src/boxes-and-kitties/worldgen/puzzles.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';

// Talking at the table, played through the real server: a lead held by Ada Marsh in The Lantern
// Below, seeded from the test process (fact learned, key item found, Ada standing in the harbour
// office), then the Talk row, a conversation with patience pips, a Tell line marked New, a checked
// line with odds and the grand roll, Show an item right and wrong, and the talk ending by patience.
const MOTION = { reducedMotion: 'no-preference' };
const LEAD = 'pz-talk';
const TIN = { key: 'tin-1', name: 'Tin of good biscuits', tags: ['consumable', 'gift'], uses: 1, consumable: 'gift', damaged: false };
const WRITTEN_REPLY = 'Ada lowers her voice. \'Somebody lit that lamp, and it was not the keeper.\'';

// A model storyteller from the fixture provider, so a Written reply is really written.
function modelSettings(saved) {
    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
    saved.oai_settings.openai_max_tokens = 300;
    saved.oai_settings.openai_max_context = 256000;
}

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

async function reopenTable(page, phone) {
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await settleCssTransitions(page);
}

// Ada holds a learn-and-tell lead whose first step is done: the fact is known (so a Tell line is
// offered), the key item is carried, and a tin of biscuits is the wrong thing to show her.
async function seedTalk(app, page, phone, { kind = false } = {}) {
    await waitForChoices(page);
    const root = campaignRoot(app);
    const id = onlyCampaign(app);
    const loaded = loadCampaign(root, id);
    expect(loaded.state.adventure, 'new campaigns play with the adventure rules').toBeTruthy();
    const world = readWorld(loaded.dir);
    const ada = world.sealed.cast.find(member => member.id === 'ada');
    expect(ada?.name).toBe('Ada Marsh');
    // The world may already give Ada a learn-and-tell lead; a second one on the same fact would repeat its Tell line.
    const own = Object.entries(loaded.state.adventure.puzzles ?? {}).find(([, entry]) => entry?.def?.pattern === 'learn-and-tell' && entry.def.holder?.npc === 'ada');
    let def = own?.[1].def;
    if (!def) {
        const { puzzles, errors } = buildPuzzles(world.sealed, { words: [{ pattern: 'learn-and-tell', act: loaded.state.act || 1, holder: 'ada' }], count: 1 });
        expect(errors).toEqual([]);
        def = JSON.parse(JSON.stringify(puzzles[0]).replaceAll('pz-1', LEAD));
    }
    const lead = own?.[0] ?? LEAD;
    const fact = def.steps[0].effects.find(effect => effect.type === 'fact.reveal')?.id;
    expect(fact, 'the lead teaches a fact').toBeTruthy();
    const key = def.items[0];
    const turn = loaded.state.turn;
    const game = {
        campaignId: loaded.campaign.id,
        seed: campaignSeed(loaded.dir),
        tierId: loaded.campaign.frozen.tier,
        lengthId: loaded.campaign.frozen.length,
        signatureId: loaded.campaign.frozen.signature ?? 'none',
        genreId: loaded.campaign.frozen.genre,
        world,
        at: new Date().toISOString(),
    };
    let state = commitEvents(root, id, loaded.state, [
        ...(own ? [] : [{ type: 'puzzle.authored', turn, data: { puzzle: def, source: 'world' } }]),
        { type: 'puzzle.found', turn, data: { id: lead, turn } },
        { type: 'effects.applied', turn, data: { stage: 'outcome', effects: [
            { type: 'fact.reveal', id: fact },
            { type: 'item.add', item: { key: key.key, name: key.name, tags: ['key'], kind: 'key' } },
            { type: 'item.add', item: TIN },
            ...(kind ? [{ type: 'npc.disposition', npc: 'ada', value: 2 }] : []),
        ] } },
        { type: 'puzzle.advanced', turn, data: { id: lead, step: 's1', by: 'arrive', solved: false, turn } },
        { type: 'scene.updated', turn, data: { scene: { ...loaded.state.scene, location: ada.location, npcsPresent: ['ada'] } } },
    ], { campaign: loaded.campaign });
    state = commitEvents(root, id, state, [tm.offerEvent(state, game, 0)], { campaign: loaded.campaign });
    expect(state.choices.talks?.map(chip => [chip.npc, chip.talk.new])).toEqual([['ada', true]]);
    await reopenTable(page, phone);
    return { def, key, lead };
}

// Holds the table's view of the wrap-up turn (reads and live updates) so the end of a talk can be
// looked at; the offline template GM writes it in a few milliseconds.
async function holdWrapUp(page) {
    const gate = { held: false, open: null };
    await page.route(url => /\/campaigns\/[^/]+$/.test(url.pathname), async route => {
        if (route.request().method() !== 'GET') return route.continue().catch(() => {});
        const response = await route.fetch();
        const json = await response.json().catch(() => null);
        const after = json?.state && json.state.mode !== 'dialogue' && !json.state.adventure?.lastTalk;
        if (gate.held && after) await new Promise(resolve => { gate.open = resolve; });
        return route.fulfill({ response, json });
    });
    await page.evaluate(() => {
        if (window.bkWrapHold) return;
        window.bkWrapHold = { on: false, queue: [] };
        const Native = window.EventSource;
        window.EventSource = class extends Native {
            addEventListener(type, listener, options) {
                if (type !== 'state') return super.addEventListener(type, listener, options);
                return super.addEventListener(type, event => {
                    let state = null;
                    try { state = JSON.parse(event.data)?.view?.state; } catch { /* not ours */ }
                    if (window.bkWrapHold.on && state && state.mode !== 'dialogue' && !state.adventure?.lastTalk) {
                        window.bkWrapHold.queue.push(() => listener.call(this, event));
                        return;
                    }
                    listener.call(this, event);
                }, options);
            }
        };
    });
    return {
        async hold() {
            gate.held = true;
            await page.evaluate(() => { window.bkWrapHold.on = true; });
        },
        async release() {
            gate.held = false;
            gate.open?.();
            await page.evaluate(() => {
                window.bkWrapHold.on = false;
                for (const run of window.bkWrapHold.queue.splice(0)) run();
            });
        },
    };
}

// Holds each /choose for a while, as a written reply from a model would.
async function slowReplies(page, ms) {
    const match = url => /\/campaigns\/[^/]+\/choose$/.test(url.pathname);
    const handler = async route => {
        await new Promise(resolve => setTimeout(resolve, ms));
        await route.continue().catch(() => {});
    };
    await page.route(match, handler);
    return () => page.unroute(match, handler);
}

const chooseAnswer = page => page.waitForResponse(response => /\/campaigns\/[^/]+\/choose$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST', { timeout: 30000 });
const itemAnswer = page => page.waitForResponse(response => /\/campaigns\/[^/]+\/item$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST', { timeout: 30000 });

// A spent pip pops, then settles as an empty dashed ring.
async function settlePips(page) {
    await expect.poll(() => page.evaluate(root => [...document.querySelectorAll(`${root} .bk-talk-pips span[data-bk-lost]`)]
        .every(pip => pip.getAnimations().every(animation => animation.playState === 'finished')), ROOT), { timeout: 3000 }).toBe(true);
}

function pips(page) {
    return page.locator(`${ROOT} .bk-talk-pips`).first().locator('span').evaluateAll(nodes => nodes
        .map(pip => (pip.dataset.bkLost ? 'lost' : pip.dataset.bkOn === 'true' ? 'on' : 'off')));
}

function talkReplies(page) {
    return page.locator(`${ROOT} :is(.bk-talk, .bk-page[data-bk-page-kind='talk']) .bk-say`);
}

/** Waits until the talk takes answers again, then opens the page with the reply. */
async function openReply(page, phone) {
    await expect(page.locator(`${ROOT} .bk-talk[data-bk-pending='false']`).first()).toBeAttached();
    await expect(page.locator(`${ROOT} .bk-talk[data-bk-pending='true']`)).toHaveCount(0);
    await goToChoice(page, talkReplies(page).first(), phone);
}

async function pressTalk(page, target, phone) {
    await goToChoice(page, target, phone);
    await press(page, target, phone);
}

// Every tap target in the talk is a full 44 px, inside the screen, and nothing scrolls sideways.
async function expectTalkTargets(page, phone) {
    const targets = page.locator(`${ROOT} :is(.bk-talk-chip, .bk-talk-line, .bk-talk-actions .bk-button, .bk-talk-own button):visible`);
    const count = await targets.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
        const target = targets.nth(i);
        await goToChoice(page, target, phone);
        await target.scrollIntoViewIfNeeded();
        await settleCssTransitions(page);
        const box = await target.evaluate(node => {
            const rect = node.getBoundingClientRect();
            return { name: node.className, height: rect.height, width: rect.width, left: rect.left, right: rect.right, screen: innerWidth };
        });
        expect(box.height, `${box.name} height`).toBeGreaterThanOrEqual(44);
        expect(box.width, `${box.name} width`).toBeGreaterThanOrEqual(44);
        expect(box.left, `${box.name} inside`).toBeGreaterThanOrEqual(-0.5);
        expect(box.right, `${box.name} inside`).toBeLessThanOrEqual(box.screen + 0.5);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)).toBe(false);
}

async function expectPair(page) {
    const actions = page.locator(`${ROOT} .bk-talk-actions .bk-button`);
    await expect(actions).toHaveText(['Show an item', 'Leave']);
    const pair = await actions.evaluateAll(nodes => nodes.map(node => {
        const box = node.getBoundingClientRect();
        const slide = node.closest('.bk-page');
        const page = slide ? [...slide.parentElement.children].indexOf(slide) : 0;
        return { width: Math.round(box.width), height: Math.round(box.height), top: Math.round(box.top), page };
    }));
    expect(Math.abs(pair[0].width - pair[1].width), 'Show an item and Leave are equal halves').toBeLessThanOrEqual(1);
    expect(pair[0].height).toBe(pair[1].height);
    if (pair[0].page === pair[1].page) expect(pair[0].top).toBe(pair[1].top);
    else expect(pair[1].page).toBe(pair[0].page + 1);
}

// Phone layouts with a stage band above a page track: the page that scrolls reaches down to the
// pager, so no empty band sits between clipped text and Previous / Next.
const TRACK_LAYOUTS = new Set(['cinema-dock', 'casebook-column', 'storybook-folio', 'tactical-minimal']);

async function expectPageReachesPager(page, name) {
    const gap = await page.evaluate(root => {
        const active = document.querySelector(`${root} .bk-story-pager .bk-page[data-bk-active='true']`);
        const bar = document.querySelector(`${root} .bk-story-pager .bk-pager-bar`);
        return Math.round(bar.getBoundingClientRect().top - active.getBoundingClientRect().bottom);
    }, ROOT);
    expect(gap, `${name} the page reaches the pager`).toBeGreaterThanOrEqual(0);
    expect(gap, `${name} the page reaches the pager`).toBeLessThanOrEqual(8);
}

async function openTalk(page, phone, device, info) {
    await goToChoicesPage(page, phone);
    const chip = page.locator(`${ROOT} .bk-talk-row .bk-talk-chip`, { hasText: 'Ada Marsh' });
    await expect(chip).toHaveCount(1);
    await expect(chip.locator('.bk-talk-verb')).toHaveText('Talk');
    await expect(chip.locator('.bk-talk-who')).toHaveText('Ada Marsh');
    await expect(chip.locator('.bk-talk-tag[data-bk-tone="new"]')).toHaveText('New');
    expect(await chip.evaluate(node => getComputedStyle(node.querySelector('.bk-talk-verb'), '::after').content)).toBe('":"');
    // The row sits above the choice plaques.
    expect(await page.evaluate(root => {
        const row = document.querySelector(`${root} .bk-talk-row`).getBoundingClientRect();
        const first = document.querySelector(`${root} .bk-plaques .bk-plaque`).getBoundingClientRect();
        return row.bottom <= first.top + 0.5;
    }, ROOT)).toBe(true);
    await expectTalkTargets(page, phone);
    await goToChoice(page, chip, phone);
    await screenshot(page, info, `dialogue-${device}-talk-row`);
    const started = chooseAnswer(page);
    await press(page, chip, phone);
    expect((await (await started).json()).dialogue).toMatchObject({ npc: 'ada', started: true });
    const lines = page.locator(`${ROOT} .bk-talk-line`).first();
    await expect(lines).toBeAttached({ timeout: 15000 });
    await goToChoice(page, lines, phone);
    await expect(page.locator(`${ROOT} .bk-talk-row`)).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-talk-head .bk-talk-who`).first()).toHaveText('Ada Marsh');
    // The person takes the stage.
    await expect(page.locator(`${ROOT} .bk-stage`)).toHaveAttribute('data-bk-actor-role', 'npc');
}

test.describe('Boxes & Kitties dialogue at the table', () => {
    for (const phone of [true, false]) {
        const device = phone ? 'phone' : 'desktop';

        test(`Chromium ${device}: talk to a main character and the Game Master`, async ({ app }, info) => {
            test.setTimeout(300000);
            const { account, page } = await openAccount(app, { phone, contextOptions: { viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 } } });
            const errors = errorsOf(page);
            const created = await account.context.request.post('/api/characters/create', {
                headers: account.headers, data: { ch_name: 'Maren', description: 'Maren tends the harbour lights.' },
            });
            expect(created.ok()).toBe(true);
            await openMode(page);
            await beginCampaign(page, {
                phone, length: 'standard', gm: 'beau',
                async beforeBegin() {
                    await goToSetupStep(page, 'character', phone);
                    await press(page, page.locator(`${ROOT} details.bk-setup-cast-drawer summary`).first(), phone);
                    const row = page.locator(`${ROOT} .bk-cast-picker-row`, { hasText: 'Maren' });
                    await row.locator('.bk-cast-picker-check').check();
                    await press(page, row.locator('.bk-cast-role-toggle'), phone);
                },
            });
            const wrap = await holdWrapUp(page);
            const { key, lead } = await seedTalk(app, page, phone);
            await goToChoicesPage(page, phone);
            await settleCssTransitions(page);

            // Campaign NPC, travelling main character, and deduplicated Game Master all appear without starving Ada.
            const chips = page.locator(`${ROOT} .bk-talk-row .bk-talk-chip`);
            await expect(chips).toHaveCount(3);
            await expect(chips.filter({ hasText: 'Ada Marsh' })).toHaveCount(1);
            await expect(chips.filter({ hasText: 'Maren' })).toHaveCount(1);
            await expect(chips.filter({ hasText: 'Beau (GM)' })).toHaveCount(1);
            for (let i = 0; i < 3; i += 1) {
                const box = await chips.nth(i).boundingBox();
                expect(box.height, `talk chip ${i} tap target`).toBeGreaterThanOrEqual(44);
            }
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `cast-${device}-after-row`);

            // Talk to the main character (Maren): real name and party role, never a raw c-... id.
            const startedMain = chooseAnswer(page);
            await pressTalk(page, chips.filter({ hasText: 'Maren' }), phone);
            await startedMain;
            await expect(page.locator(`${ROOT} .bk-talk-head .bk-talk-who`).first()).toHaveText('Maren');
            await expectTalkTargets(page, phone);
            await expectPair(page);
            const mainPipsBefore = (await pips(page)).length;
            expect(mainPipsBefore).toBeGreaterThanOrEqual(3);

            // Pick Maren's Tell or Ask line, then inspect the in-character bubble.
            const tellMain = page.locator(`${ROOT} .bk-talk-line[data-bk-kind='tell']`);
            const lineToPick = (await tellMain.count()) > 0 ? tellMain.first() : page.locator(`${ROOT} .bk-talk-line`).first();
            const lineDone = chooseAnswer(page);
            await pressTalk(page, lineToPick, phone);
            await lineDone;
            const replies = talkReplies(page);
            await openReply(page, phone);
            await expect(page.locator(`${ROOT} :is(.bk-talk, .bk-page[data-bk-page-kind='talk']) .bk-bubble[data-bk-role='party'] .bk-bubble-name`).first()).toHaveText('Maren');
            expect((await replies.allTextContents()).join(' ')).not.toMatch(/\bc-[a-f0-9]{10,}\b/);
            await settlePips(page);
            await screenshot(page, info, `cast-${device}-after-main`);

            // Show an item to Maren: wrong item costs a pip, right key item solves the open lead.
            const wrong = itemAnswer(page);
            await pressTalk(page, page.locator(`${ROOT} .bk-talk-show`), phone);
            await expect(page.locator(`${ROOT} .bk-bag-ask[aria-label='Show it to'] .bk-bag-prompt`)).toHaveText('Show it to Maren');
            await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='tin-1']`), phone);
            expect((await (await wrong).json()).result.result).not.toBe('matched');
            await openReply(page, phone);

            await wrap.hold();
            const right = itemAnswer(page);
            await pressTalk(page, page.locator(`${ROOT} .bk-talk-show`), phone);
            await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='${key.key}']`), phone);
            expect((await (await right).json()).result.result).toBe('matched');
            await expect(page.locator(`${ROOT} .bk-talk[data-bk-ended='solved'] .bk-talk-end`)).toHaveText('That settles it with Maren.');
            await wrap.release();
            await waitForChoices(page);
            await expect(page.locator(`${ROOT} .bk-talk`)).toHaveCount(0);
            expect((await stored(app)).state.adventure.puzzles[lead].status).toBe('solved');

            // Talk to the Game Master (Beau): clean display name, never npc-gm-avatar or gm:table.
            await goToChoicesPage(page, phone);
            const gmChip = page.locator(`${ROOT} .bk-talk-row .bk-talk-chip`, { hasText: 'Beau (GM)' });
            await expect(gmChip).toHaveCount(1);
            const startedGm = chooseAnswer(page);
            await pressTalk(page, gmChip, phone);
            await startedGm;
            await expect(page.locator(`${ROOT} .bk-talk-head .bk-talk-who`).first()).toHaveText('Beau');
            const gmLineDone = chooseAnswer(page);
            await pressTalk(page, page.locator(`${ROOT} .bk-talk-line`).first(), phone);
            await gmLineDone;
            await openReply(page, phone);
            await expect(page.locator(`${ROOT} :is(.bk-talk, .bk-page[data-bk-page-kind='talk']) .bk-bubble[data-bk-role='gm'] .bk-bubble-name`).first()).toHaveText('Beau');
            expect((await replies.allTextContents()).join(' ')).not.toMatch(/npc-gm-avatar|gm:table/);
            await settlePips(page);
            await screenshot(page, info, `cast-${device}-after-gm`);

            // Leave returns to normal choices cleanly.
            const left = chooseAnswer(page);
            await pressTalk(page, page.locator(`${ROOT} .bk-talk-leave`), phone);
            await left;
            await waitForChoices(page);
            await expect(page.locator(`${ROOT} .bk-talk`)).toHaveCount(0);
            expect(errors).toEqual([]);
        });

        test(`Chromium ${device}: the Talk row and five cards with an encounter card fit the screen`, async ({ app }, info) => {
            test.setTimeout(300000);
            const { page } = await openAccount(app, { phone });
            const errors = errorsOf(page);
            await openMode(page);
            await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
            // The worst case beside a sealed set: five cards, the encounter card and a Talk row of three.
            const CROWD = {
                texts: [
                    'Search the harbour office for the keeper\'s tide log',
                    'Climb the slick quay steps to the old signal post',
                    'Follow the wet footprints towards the chapel',
                    'Barter with the fishwife for her lantern oil',
                    'Wait in the doorway and watch who comes for the key',
                ],
                encounter: { id: 't9s0e', kind: 'encounter', text: 'Stand against the thing in the keeper\'s coat', frame: 'skirmish', risk: 'deadly', encounterId: 'keeper' },
                talks: [
                    { id: 't9s0k0', text: 'Talk: Ada Marsh', kind: 'talk', npc: 'ada', talk: { new: true } },
                    { id: 't9s0k1', text: 'Talk: Martin Crane', kind: 'talk', npc: 'martin', talk: { new: false } },
                    { id: 't9s0k2', text: 'Talk: The Keeper', kind: 'talk', npc: 'the-keeper', talk: { new: false } },
                ],
            };
            const crowd = (state, crowded) => {
                const base = state.choices.offered[0];
                state.choices.offered = crowded.texts.map((text, i) => ({ ...base, id: `t9s0c${i}`, text }));
                state.choices.encounter = { ...base, ...crowded.encounter };
                state.choices.talks = crowded.talks;
            };
            await page.route(url => /\/campaigns\/[^/]+$/.test(url.pathname), async route => {
                if (route.request().method() !== 'GET') return route.continue().catch(() => {});
                const response = await route.fetch();
                const json = await response.json().catch(() => null);
                if (json?.state?.phase === 'awaiting-choice' && json.state.choices?.offered?.length) crowd(json.state, CROWD);
                return route.fulfill({ response, json });
            });
            await page.evaluate(crowded => {
                const add = window.EventSource.prototype.addEventListener;
                window.EventSource.prototype.addEventListener = function (name, fn, opts) {
                    if (name !== 'state' || typeof fn !== 'function') return add.call(this, name, fn, opts);
                    return add.call(this, name, event => {
                        try {
                            const data = JSON.parse(event.data);
                            const state = data?.view?.state;
                            if (state?.phase === 'awaiting-choice' && state.choices?.offered?.length) {
                                const base = state.choices.offered[0];
                                state.choices.offered = crowded.texts.map((text, i) => ({ ...base, id: `t9s0c${i}`, text }));
                                state.choices.encounter = { ...base, ...crowded.encounter };
                                state.choices.talks = crowded.talks;
                            }
                            return fn(new window.MessageEvent('state', { data: JSON.stringify(data), lastEventId: event.lastEventId }));
                        } catch {
                            return fn(event);
                        }
                    }, opts);
                };
            }, CROWD);
            await reopenTable(page, phone);
            const sizes = phone ? [[393, 852], [360, 780]] : [[1280, 900]];
            for (const [width, height] of sizes) {
                await page.setViewportSize({ width, height });
                await settleCssTransitions(page);
                await goToChoicesPage(page, phone);
                await expect(page.locator(`${ROOT} .bk-talk-row .bk-talk-chip`)).toHaveCount(3);
                await expect(page.locator(`${ROOT} .bk-plaques .bk-plaque`)).toHaveCount(5);
                await expect(page.locator(`${ROOT} .bk-encounter .bk-plaque`)).toHaveCount(1);
                await page.evaluate(root => {
                    const slide = document.querySelector(`${root} .bk-page--choices`);
                    if (slide) slide.scrollTop = 0;
                }, ROOT);
                await screenshot(page, info, `dialogue-${device}-talk-row-worst-${width}x${height}-top`);
                // The choices page scrolls on phones with five cards and an encounter card, Talk row or not;
                // at the end of that one scroll the encounter card clears the tab bar.
                await page.evaluate(root => {
                    const slide = document.querySelector(`${root} .bk-page--choices`);
                    if (slide) slide.scrollTop = slide.scrollHeight;
                }, ROOT);
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
                const fit = await page.evaluate(root => {
                    const box = node => node.getBoundingClientRect();
                    const row = document.querySelector(`${root} .bk-talk-row`);
                    const chips = [...row.querySelectorAll('.bk-talk-chip')].map(box);
                    const tabs = document.querySelector(`${root} .bk-tabs`);
                    const floor = tabs && tabs.getClientRects().length ? box(tabs).top : innerHeight;
                    const encounter = box(document.querySelector(`${root} .bk-encounter .bk-plaque`));
                    return {
                        chipHeights: chips.map(chip => chip.height),
                        rows: new Set(chips.map(chip => Math.round(chip.top))).size,
                        rowHeight: box(row).height,
                        rowInside: box(row).left >= -0.5 && box(row).right <= innerWidth + 0.5 && chips.every(chip => chip.right <= box(row).right + 0.5),
                        wide: document.documentElement.scrollWidth > innerWidth + 1,
                        pageScroll: document.documentElement.scrollHeight > innerHeight + 1,
                        encounterBottom: encounter.bottom,
                        floor,
                    };
                }, ROOT);
                for (const height_ of fit.chipHeights) expect(height_, 'chip tap target').toBeGreaterThanOrEqual(44);
                expect(fit.wide, `${width}x${height} no sideways scroll`).toBe(false);
                expect(fit.rowInside, `${width}x${height} every chip inside the row`).toBe(true);
                expect(fit.pageScroll, `${width}x${height} the page itself never scrolls`).toBe(false);
                if (phone) {
                    expect(fit.rows, `${width}x${height} three people take at most two rows`).toBeLessThanOrEqual(2);
                    expect(fit.rowHeight, `${width}x${height} the Talk row stays compact`).toBeLessThanOrEqual(2 * 44 + 8);
                    expect(fit.encounterBottom, `${width}x${height} the encounter card clears the tab bar`).toBeLessThanOrEqual(fit.floor + 0.5);
                }
                await screenshot(page, info, `dialogue-${device}-talk-row-worst-${width}x${height}-end`);
            }
            expect(errors).toEqual([]);
        });

        test(`Chromium ${device}: a conversation with patience, a New Tell line, a checked line with the grand roll and Show an item right and wrong`, async ({ app }, info) => {
            test.setTimeout(300000);
            const { page } = await openAccount(app, { phone, contextOptions: MOTION });
            const errors = errorsOf(page);
            await openMode(page);
            await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
            const wrap = await holdWrapUp(page);
            const { key, lead } = await seedTalk(app, page, phone, { kind: true });
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-dice', 'grand-roll');
            await openTalk(page, phone, device, info);

            // Ada is kinder now: patience 3 + 1 = 4, every pip full. A Tell line is New; four lines at most.
            expect(await pips(page)).toEqual(['on', 'on', 'on', 'on']);
            await expect(page.locator(`${ROOT} .bk-talk-pips`).first()).toHaveAttribute('aria-label', 'Patience: 4 of 4');
            const lines = page.locator(`${ROOT} .bk-talk-line`);
            expect(await lines.count()).toBeLessThanOrEqual(4);
            const tell = page.locator(`${ROOT} .bk-talk-line[data-bk-kind='tell']`);
            await expect(tell.locator('.bk-talk-tag[data-bk-tone="new"]')).toHaveText('New');
            await expect(page.locator(`${ROOT} .bk-talk-actions .bk-button`)).toHaveText(['Show an item', 'Leave']);
            await expectTalkTargets(page, phone);
            await expectPair(page);
            await goToChoice(page, tell, phone);
            await screenshot(page, info, `dialogue-${device}-open`);
            await screenshot(page, info, `dialogue-${device}-tell-new`);

            // No dead waiting: the picked line shows at once with the reply pending while /choose works.
            const fastReplies = await slowReplies(page, 1500);
            const told = chooseAnswer(page);
            const tellText = await tell.locator('.bk-plaque-text').textContent();
            const clicked = Date.now();
            await press(page, tell, phone);
            const thinking = page.locator(`${ROOT} .bk-talk-wait`);
            await expect(thinking).toBeAttached({ timeout: 1000 });
            if (!phone) await expect(thinking).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-talk[data-bk-pending='true']`).first()).toBeAttached();
            expect(Date.now() - clicked, 'the line shows before the answer').toBeLessThan(1400);
            await expect(page.locator(`${ROOT} .bk-talk-act`)).toHaveText(tellText);
            await expect(thinking.locator('span').first()).toHaveText('Thinking');
            await expect(page.locator(`${ROOT} .bk-talk-line[data-bk-state='chosen']`)).toHaveCount(1);
            await goToChoice(page, thinking, phone);
            await screenshot(page, info, `dialogue-${device}-pending-reply`);
            // The rest of the table still answers while the reply is on its way.
            if (phone) {
                await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='sheet']`), phone);
                await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'sheet');
                await press(page, page.locator(`${ROOT} .bk-tabs .bk-tab[data-bk-tab='story']`), phone);
            }
            const toldBody = await (await told).json();
            expect(toldBody.dialogue).toMatchObject({ npc: 'ada', kind: 'tell', cost: 1, ended: null });
            await openReply(page, phone);
            await expect(talkReplies(page).first()).toContainText(toldBody.dialogue.reply.text.slice(0, 20));
            expect(await pips(page)).toEqual(['on', 'on', 'on', 'lost']);
            await expect(tell).toHaveCount(0);

            // A checked line: the odds line on the plaque, then the grand roll from ruling.check.
            const checked = page.locator(`${ROOT} .bk-talk-line:has(.bk-odds)`);
            await expect(checked).toHaveCount(1);
            await expect(checked.locator('.bk-odds-exact')).toHaveText(/^\d+%, /);
            const odds = await checked.locator('.bk-odds-exact').textContent();
            await goToChoice(page, checked, phone);
            await checked.scrollIntoViewIfNeeded();
            await settlePips(page);
            await screenshot(page, info, `dialogue-${device}-odds-line`);
            const pressed = chooseAnswer(page);
            await press(page, checked, phone);
            const pressedBody = await (await pressed).json();
            expect(pressedBody.ruling?.check, 'the ruling carries the check').toBeTruthy();
            expect(odds.startsWith(`${pressedBody.ruling.check.chance}%`)).toBe(true);
            const theatre = page.locator(`${ROOT} .bk-theatre`);
            await expect(theatre).toBeVisible();
            await expect(theatre).toHaveAttribute('data-bk-roll', 'go');
            await page.waitForTimeout(700);
            await screenshot(page, info, `dialogue-${device}-grand-roll`);
            await expect(thinking).toBeAttached();
            if (!phone) await expect(thinking).toBeVisible();
            await expect(theatre).toHaveCount(0, { timeout: 4000 });
            await expect(thinking).toHaveCount(0);
            await expect(page.locator(`${ROOT} .bk-talk[data-bk-pending='true']`)).toHaveCount(0);
            expect(await pips(page)).toEqual(['on', 'on', 'lost', 'off']);
            await fastReplies();

            // Show an item, wrong: the tin costs a pip and earns a refusal.
            const wrong = itemAnswer(page);
            await pressTalk(page, page.locator(`${ROOT} .bk-talk-show`), phone);
            if (phone) await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'items');
            await expect(page.locator(`${ROOT} .bk-bag-ask[aria-label='Show it to'] .bk-bag-prompt`)).toHaveText('Show it to Ada Marsh');
            await screenshot(page, info, `dialogue-${device}-show-an-item`);
            await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='tin-1']`), phone);
            if (phone) await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', 'story');
            const wrongBody = await (await wrong).json();
            expect(wrongBody.result.result).not.toBe('matched');
            await expect(page.locator(`${ROOT} .bk-talk-act`)).toHaveText('Tin of good biscuits');
            await openReply(page, phone);
            expect(await pips(page)).toEqual(['on', 'lost', 'off', 'off']);
            expect((await stored(app)).state.adventure.talk.patience).toBe(1);
            await goToChoicesPage(page, phone);
            await settlePips(page);
            await screenshot(page, info, `dialogue-${device}-wrong-show-pip-lost`);

            // Show an item, right: the copied page settles it and the table goes back to normal.
            await wrap.hold();
            const right = itemAnswer(page);
            await pressTalk(page, page.locator(`${ROOT} .bk-talk-show`), phone);
            await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='${key.key}']`), phone);
            expect((await (await right).json()).result.result).toBe('matched');
            await expect(page.locator(`${ROOT} .bk-talk[data-bk-ended='solved'] .bk-talk-end`)).toHaveText('That settles it with Ada Marsh.');
            await expect(page.locator(`${ROOT} .bk-talk-line, ${ROOT} .bk-talk-actions`)).toHaveCount(0);
            await expect(page.locator(`${ROOT} .bk-stage`)).not.toHaveAttribute('data-bk-actor-role', 'npc');
            await goToChoicesPage(page, phone);
            await screenshot(page, info, `dialogue-${device}-right-show-solved`);
            await wrap.release();
            await waitForChoices(page);
            await expect(page.locator(`${ROOT} .bk-talk`)).toHaveCount(0);
            const after = (await stored(app)).state;
            expect(after.mode).toBe('exploration');
            expect(after.adventure.puzzles[lead].status).toBe('solved');
            expect(errors).toEqual([]);
        });

        test(`Chromium ${device}: a typed line goes to choose, a wrong show runs out of patience and the table returns to normal`, async ({ app }, info) => {
            test.setTimeout(300000);
            const { page } = await openAccount(app, { phone });
            const errors = errorsOf(page);
            const posts = [];
            page.on('request', request => {
                if (request.method() === 'POST' && /\/choose$/.test(new URL(request.url()).pathname)) posts.push(request.postDataJSON());
            });
            await openMode(page);
            await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
            const wrap = await holdWrapUp(page);
            await seedTalk(app, page, phone);
            const turn = (await stored(app)).state.turn;
            await openTalk(page, phone, device, info);
            // Ada is wary: patience 3 - 1 = 2.
            expect(await pips(page)).toEqual(['on', 'on']);

            // A typed line through the composer goes to /choose as a free action.
            if (phone) {
                await pressTalk(page, page.locator(`${ROOT} .bk-talk-own .bk-act-speak-pill`), phone);
            } else {
                await pressTalk(page, page.locator(`${ROOT} .bk-talk-own .bk-free-action-pill`), phone);
            }
            const typed = chooseAnswer(page);
            if (phone) {
                await page.locator(`${ROOT} .bk-action-sheet textarea`).first().fill('What is going on here?');
                await press(page, page.locator(`${ROOT} .bk-action-sheet .bk-free-action-submit`), phone);
            } else {
                const input = page.locator(`${ROOT} .bk-talk-own #bk-free-action-input`);
                await input.fill('What is going on here?');
                await input.press('Enter');
            }
            const typedBody = await (await typed).json();
            expect(posts.at(-1)).toEqual({ seq: expect.any(Number), freeAction: 'What is going on here?' });
            expect(typedBody.dialogue).toMatchObject({ npc: 'ada', topic: 'ask-here', cost: 1 });
            await openReply(page, phone);
            expect(await pips(page)).toEqual(['on', 'lost']);

            // The wrong show spends the last pip: the talk ends by patience.
            await wrap.hold();
            const wrong = itemAnswer(page);
            await pressTalk(page, page.locator(`${ROOT} .bk-talk-show`), phone);
            await press(page, page.locator(`${ROOT} .bk-bag-slot[data-bk-key='tin-1']`), phone);
            const wrongBody = await (await wrong).json();
            expect(wrongBody.state.mode).toBe('exploration');
            expect(wrongBody.state.adventure.lastTalk).toMatchObject({ npc: 'ada', reason: 'patience', exchanges: 2 });
            const ended = page.locator(`${ROOT} .bk-talk[data-bk-ended='patience']`);
            await expect(ended.locator('.bk-talk-end')).toHaveText('Ada Marsh has had enough of talking.');
            expect(await pips(page)).toEqual(['lost', 'off']);
            await expect(page.locator(`${ROOT} .bk-talk-act`)).toHaveText('Tin of good biscuits');
            await expect(page.locator(`${ROOT} .bk-talk-line, ${ROOT} .bk-talk-actions`)).toHaveCount(0);
            await goToChoicesPage(page, phone);
            await settlePips(page);
            await screenshot(page, info, `dialogue-${device}-ended-by-patience`);

            // The wrap-up is narrated as the turn and normal choices come back.
            await wrap.release();
            await waitForChoices(page);
            await expect(page.locator(`${ROOT} .bk-talk`)).toHaveCount(0);
            await expect(page.locator(`${ROOT} .bk-plaques .bk-plaque:not([disabled])`).first()).toBeVisible();
            const after = (await stored(app)).state;
            expect(after.mode).toBe('exploration');
            expect(after.turn).toBe(turn + 1);
            expect(after.adventure.lastTalk ?? null).toBe(null);
            await goToChoicesPage(page, phone);
            await screenshot(page, info, `dialogue-${device}-back-to-normal`);
            expect(errors).toEqual([]);
        });

        test(`Chromium ${device}: a Written reply follows its line through the live stream while the lines stay open`, async ({ app }, info) => {
            test.setTimeout(300000);
            const held = { open: null };
            const writing = new Promise(resolve => { held.open = resolve; });
            const asked = [];
            app.provider.mode.reply = async body => {
                const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
                let content = '{}';
                if (/You write one reply spoken by one person/.test(prompt)) {
                    asked.push(Date.now());
                    await writing;
                    content = WRITTEN_REPLY;
                } else if (/Open the story\./.test(prompt)) content = 'Fog rolls in off the harbour while the lamp burns on out at sea.';
                else if (/Narrate this turn:/.test(prompt)) content = 'The harbour office creaks in the wind.';
                return { id: `bk-talk-${asked.length}`, object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] };
            };
            try {
                const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: modelSettings, contextOptions: MOTION });
                await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
                const errors = errorsOf(page);
                await openMode(page);
                await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
                await seedTalk(app, page, phone);
                await openTalk(page, phone, device, info);
                const ask = page.locator(`${ROOT} .bk-talk-line`, { hasText: 'what is going on here' });
                const askText = await ask.locator('.bk-plaque-text').textContent();
                const answer = chooseAnswer(page);
                await pressTalk(page, ask, phone);
                // The line answers while the model is still writing: the reply is held until the test lets it go.
                const body = await (await answer).json();
                expect(asked.length, 'the reply is being written').toBe(1);
                expect(body.dialogue).toMatchObject({ npc: 'ada', kind: 'ask', reply: null, writing: true });
                const thinking = page.locator(`${ROOT} .bk-talk-wait`);
                await expect(thinking.locator('span').first()).toHaveText('Thinking');
                await expect(page.locator(`${ROOT} .bk-talk-act`)).toHaveText(askText);
                await expect(page.locator(`${ROOT} :is(.bk-talk, .bk-page[data-bk-page-kind='talk']) .bk-spoken-line`)).toHaveCount(0);
                const replies = talkReplies(page);
                await expect(replies).toHaveCount(0);
                await goToChoice(page, page.locator(`${ROOT} .bk-talk-line:not([disabled])`).first(), phone);
                const leave = page.locator(`${ROOT} .bk-talk-leave`);
                await goToChoice(page, leave, phone);
                await expect(leave).toBeEnabled();
                await goToChoice(page, thinking, phone);
                await screenshot(page, info, `dialogue-${device}-written-reply-thinking`);
                held.open();
                // The reply lands on the open table through the live stream, no reload.
                await expect(replies.first()).toContainText(WRITTEN_REPLY.slice(0, 24), { timeout: 15000 });
                await expect(thinking).toHaveCount(0);
                await expect.poll(async () => (await stored(app)).state.adventure.talk?.reply?.source, { timeout: 15000 }).toBe('model');
                await openReply(page, phone);
                await screenshot(page, info, `dialogue-${device}-written-reply-landed`);
                expect(errors).toEqual([]);
            } finally {
                held.open();
                app.provider.mode.reply = null;
            }
        });

        test(`Chromium ${device}: Table Studio sets Dialogue replies to Quick or Written for the campaign`, async ({ app }, info) => {
            test.setTimeout(240000);
            const { page } = await openAccount(app, { phone });
            const errors = errorsOf(page);
            const puts = [];
            page.on('request', request => {
                if (request.method() === 'PUT' && /\/campaigns\/[^/]+\/table$/.test(new URL(request.url()).pathname)) puts.push(request.postDataJSON());
            });
            await openMode(page);
            await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
            await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
            await openStudioTab(page, 'notes', phone);
            const field = page.locator(`${ROOT} [data-bk-field='story.dialogueReplies']`);
            await field.scrollIntoViewIfNeeded();
            await expect(field.locator('.bk-studio-label')).toHaveText('Dialogue replies');
            const written = field.locator('.bk-studio-segment[data-bk-value=\'written\']');
            const quick = field.locator('.bk-studio-segment[data-bk-value=\'quick\']');
            await expect(written).toHaveText('Written');
            await expect(quick).toHaveText('Quick');
            await expect(written).toHaveAttribute('aria-pressed', 'true');
            await expect(quick).toHaveAttribute('aria-pressed', 'false');
            for (const node of [written, quick]) {
                const box = await node.boundingBox();
                expect(box.height).toBeGreaterThanOrEqual(44);
            }
            await press(page, quick, phone);
            await expect(quick).toHaveAttribute('aria-pressed', 'true');
            await expect.poll(async () => (await stored(app)).state.table?.story?.dialogueReplies, { timeout: 15000 }).toBe('quick');
            expect(puts.at(-1)?.story?.dialogueReplies).toBe('quick');
            await field.scrollIntoViewIfNeeded();
            await screenshot(page, info, `dialogue-${device}-studio-replies-quick`);
            await press(page, written, phone);
            await expect.poll(async () => (await stored(app)).state.table?.story?.dialogueReplies, { timeout: 15000 }).toBe('written');
            await expect(written).toHaveAttribute('aria-pressed', 'true');
            expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)).toBe(false);
            expect(errors).toEqual([]);
        });

        test(`Chromium ${device}: the conversation view fits every Table Studio layout and Classic scroll`, async ({ app }, info) => {
            test.setTimeout(600000);
            const { page } = await openAccount(app, { phone });
            const errors = errorsOf(page);
            await openMode(page);
            await beginCampaign(page, { phone, tier: 'alley-cat', length: 'standard' });
            await seedTalk(app, page, phone);
            await openTalk(page, phone, device, info);
            const studio = async () => {
                await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
                await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
                await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
            };
            const back = async () => {
                await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
                await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
                await waitForChoices(page);
                await settleCssTransitions(page);
            };
            const check = async name => {
                const lines = page.locator(`${ROOT} .bk-talk-line`);
                await expect(lines.first()).toBeAttached({ timeout: 15000 });
                await goToChoice(page, lines.first(), phone);
                await settleCssTransitions(page);
                expect(await layoutProblems(page), `${name} layout problems`).toEqual([]);
                await screenshot(page, info, `dialogue-${device}-layout-${name}`);
                const targets = [
                    ['pips', page.locator(`${ROOT} .bk-talk-pips`).first()],
                    ...Array.from({ length: await lines.count() }, (_, i) => ['line', lines.nth(i)]),
                    ['leave', page.locator(`${ROOT} .bk-talk-leave`)],
                    ['show', page.locator(`${ROOT} .bk-talk-show`)],
                    ...Array.from(await page.locator(`${ROOT} .bk-talk-own button:visible`).all(), button => ['own action', button]),
                ];
                for (const [kind, control] of targets) {
                    await goToChoice(page, control, phone);
                    await control.scrollIntoViewIfNeeded();
                    await settleCssTransitions(page);
                    const part = await control.evaluate((node, { root, kind }) => {
                        const tabs = document.querySelector(`${root} .bk-tabs`);
                        const floor = tabs?.getClientRects().length ? tabs.getBoundingClientRect().top : innerHeight;
                        const talk = node.closest('.bk-talk');
                        const box = talk.getBoundingClientRect();
                        const rect = node.getBoundingClientRect();
                        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                        const sideways = [...talk.querySelectorAll('*')].filter(child => {
                            if (!child.getClientRects().length) return false;
                            const childBox = child.getBoundingClientRect();
                            return childBox.right > box.right + 0.5 || childBox.left < box.left - 0.5;
                        }).map(child => child.className);
                        return {
                            wide: document.documentElement.scrollWidth > innerWidth + 1,
                            talkInside: box.left >= -0.5 && box.right <= innerWidth + 0.5,
                            sideways,
                            height: rect.height,
                            inView: rect.top >= -0.5 && rect.bottom <= floor + 0.5 && rect.left >= -0.5 && rect.right <= innerWidth + 0.5,
                            onTop: Boolean(hit && (hit === node || node.contains(hit))),
                            pips: kind === 'pips' ? [...node.querySelectorAll('span')].map(pip => {
                                const r = pip.getBoundingClientRect();
                                const style = getComputedStyle(pip);
                                return r.width >= 8 && r.height >= 8 && style.visibility === 'visible' && Number(style.opacity) > 0.5;
                            }) : [],
                        };
                    }, { root: ROOT, kind });
                    expect(part.wide, `${name} no sideways page scroll`).toBe(false);
                    expect(part.talkInside, `${name} the conversation stays inside the screen`).toBe(true);
                    expect(part.sideways, `${name} nothing in the conversation sticks out sideways`).toEqual([]);
                    expect(part.inView, `${name} ${kind} comes into view`).toBe(true);
                    expect(part.onTop, `${name} ${kind} is not covered`).toBe(true);
                    if (phone && kind !== 'pips') expect(part.height, `${name} ${kind} tap target`).toBeGreaterThanOrEqual(44);
                    if (kind === 'pips') {
                        expect(part.pips.length, `${name} patience pips`).toBe((await stored(app)).state.adventure.talk.max);
                        expect(part.pips.every(Boolean), `${name} every pip is visible`).toBe(true);
                    }
                }
            };

            for (const preset of ['phantom-stage', 'cinema-dock', 'standing-stage', 'casebook-column', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'storybook-folio', 'tactical-minimal']) {
                await studio();
                await openStudioTab(page, 'layout', phone);
                const target = page.locator(`${ROOT} .bk-studio-target-btn[data-bk-target='${device}']`);
                if (await target.getAttribute('aria-pressed') !== 'true') await press(page, target, phone);
                const card = page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${preset}']`);
                await card.scrollIntoViewIfNeeded();
                await press(page, card, phone);
                await expect(card).toHaveAttribute('aria-pressed', 'true');
                await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
                await back();
                await check(preset);
                if (phone && TRACK_LAYOUTS.has(preset)) {
                    await expectPageReachesPager(page, `${preset} talk`);
                    const prev = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
                    for (let i = 0; i < 12 && !(await prev.isDisabled()); i += 1) await press(page, prev, phone);
                    await expect(page.locator(`${ROOT} .bk-page--choices[data-bk-active='true']`)).toHaveCount(0);
                    await settleCssTransitions(page);
                    await expectPageReachesPager(page, `${preset} story page`);
                    await goToChoicesPage(page, phone);
                }
            }
            // Classic scroll on the device's default layout.
            await studio();
            await openStudioTab(page, 'layout', phone);
            const home = page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${phone ? 'phantom-stage' : 'storybook-folio'}']`);
            await home.scrollIntoViewIfNeeded();
            await press(page, home, phone);
            await openStudioTab(page, 'stage-type', phone);
            await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='type.flow'] .bk-studio-segment[data-bk-value='scroll']`), phone);
            await back();
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-flow', 'scroll');
            await check('scroll');
            expect((await stored(app)).state.mode, 'the talk stayed open throughout').toBe('dialogue');
            expect(errors).toEqual([]);
        });
    }
});
