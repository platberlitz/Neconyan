/* global innerHeight */
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, chooseBest, contrastProblems, goToChoice, goToChoicesPage, layoutProblems, openAccount, press, screenshot, tableState, takeAdvance } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, expectWrittenEnding, faceAndWords, follow, lastRoll, openKamige, phase, playOne, settled, turnTo } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Routes (milestone V6): free time, the choice that decides whose story is followed, and the ending of that story.

const TOBY = 'tobias-toby-penhallow';
const { kamige: STORY, words: { places: { places: PLACES } } } = JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/kneading-you.json', import.meta.url), 'utf8'));
const LIKES = new Set(STORY.people[TOBY].likes);

/** What an answer is worth to Toby, by the words on its card. */
const WORTH = new Map(STORY.chart.scenes.flatMap(scene => scene.decisions ?? []).flatMap(({ options }) => options).map(option => [
    option.label,
    (option.effects ?? []).filter(effect => effect.npc === TOBY).reduce((sum, effect) => sum + effect.amount, 0)
        + (option.tags ?? []).filter(tag => LIKES.has(tag)).length,
]));

const CHOICES = `${ROOT} .bk-page--choices`;
const ACTIVE_CHOICES = `${CHOICES}[data-bk-active="true"]`;
const ANSWER = `${CHOICES} .bk-plaque-plain[data-bk-kind="decision"]:not([disabled])`;

/** The words each heart event of Toby's opens with. */
const HEARTS = STORY.people[TOBY].events.map(({ id }) => STORY.scripts.hearts[id][0].text);
const RESULTS = PLACES.flatMap(place => place.actions).find(action => action.text.startsWith('Keep the old canteen oven')).results;
const OVEN = `${CHOICES} .bk-plaque:has-text("Keep the old canteen oven"):not([disabled])`;

/** Back to the first page of what was just told. */
async function turnToStart(page, phone) {
    const back = page.locator(`${ROOT} .bk-pager-prev`);
    for (let turned = 0; turned < 40 && await back.isEnabled(); turned++) await press(page, back, phone);
}

async function answerForToby(page, phone) {
    const labels = (await page.locator(ANSWER).allInnerTexts()).map(text => text.trim());
    const worth = labels.map(label => WORTH.get(label) ?? 0);
    const answer = page.locator(ANSWER).nth(worth.indexOf(Math.max(...worth)));
    await goToChoice(page, answer, phone);
    return press(page, answer, phone);
}

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`plays from free time to the end of Toby's story on ${size}`, async ({ app }, info) => {
        test.setTimeout(480000);
        const { page } = await openAccount(app, { phone });
        let address = null;
        page.on('request', request => { address = request.url().match(/^.*\/campaigns\/[^/]+(?=\/choose$)/)?.[0] ?? address; });
        const kamigeNow = async () => {
            const body = await (await page.request.get(address)).json();
            return (body.view ?? body).state.kamige;
        };
        const open = id => press(page, page.locator(phone ? `${ROOT} .bk-tab[data-bk-tab="${id}"]` : `${ROOT} .bk-bonds-switch-btn[data-bk-opens="${id}"]`), phone);
        const bonds = page.locator(`${ROOT} .bk-bonds`);

        await openKamige(page);
        await beginStory(page, 'Kneading You', phone);
        await follow(page, () => playOne(page, phone, 0));

        const shown = new Set();
        const once = name => !shown.has(name) && shown.add(name);
        for (let turn = 1; turn < 260; turn++) {
            if ((await tableState(page)).view !== 'table') break;
            await settled(page);
            await closeStageCard(page, phone);
            if (await phase(page) === 'awaiting-advance') {
                await takeAdvance(page, phone);
                continue;
            }
            const { scene, route } = await kamigeNow();
            await goToChoicesPage(page, phone);
            const asked = await page.locator(ANSWER).count() > 0;
            if (asked && scene.kind === 'free-time' && once('free time')) {
                await expect(page.locator(ANSWER).filter({ hasText: 'Toby' })).toBeVisible();
                await screenshot(page, info, `routes-free-time-${size}`);
                if (!phone) expect((await faceAndWords(page)).over, 'an ordinary choice leaves the face clear').toEqual([]);
                expect(await layoutProblems(page)).toEqual([]);
            }
            if (asked && scene.kind === 'route-lock' && once('lock')) {
                expect(route, 'nothing is settled before the answer').toBeNull();
                const active = page.locator(ACTIVE_CHOICES);
                await expect(active).toContainText('This choice decides whose story you follow.');
                await expect(active.locator('.bk-route-closed')).toHaveText('Noor\'s own story is closed this time.');
                await expect(active.locator('[data-bk-kind="decision"]:not([disabled])')).toHaveCount(4);
                const covered = await active.evaluate(box => {
                    const page = box.getBoundingClientRect();
                    return [...box.querySelectorAll('[data-bk-kind="decision"]')].map(card => card.getBoundingClientRect())
                        .map(card => Math.round(Math.max(page.top - card.top, card.bottom - Math.min(page.bottom, innerHeight)))).filter(px => px > 0);
                });
                expect(covered, 'every answer is in sight without turning or scrolling').toEqual([]);
                expect(await page.locator(ANSWER).count()).toBe(4);
                await screenshot(page, info, `routes-lock-${size}`);
                if (!phone) expect((await faceAndWords(page)).over, 'the route question leaves the face clear').toEqual([]);
                expect(await layoutProblems(page)).toEqual([]);
                expect(await contrastProblems(page, { text: ['.bk-route-closed'] })).toEqual([]);
                await open('bonds');
                await expect(bonds).toContainText('\'Second Apron\', during \'Snow on the Line\'');
                await expect(bonds).toContainText('Noor\'s own story is closed this time. It opens in a later telling, once you\'ve finished one of these stories: Toby, Billie.');
                await expect(bonds).not.toContainText('You are following');
                await screenshot(page, info, `routes-heart-event-${size}`);
                await open('story');
                await goToChoicesPage(page, phone);
            }
            if (route && once('route')) {
                expect(route).toEqual({ npc: TOBY, title: null });
                await open('bonds');
                await expect(bonds).toContainText('You are following Toby\'s story.');
                await screenshot(page, info, `routes-following-${size}`);
                expect(await layoutProblems(page)).toEqual([]);
                await open('story');
                await goToChoicesPage(page, phone);
            }
            if (scene.kind === 'finale') {
                await lastRoll(page, () => chooseBest(page, phone));
            } else if (asked && await page.locator(OVEN).count() && once('roll')) {
                const oven = page.locator(OVEN);
                await goToChoice(page, oven, phone);
                await follow(page, () => press(page, oven, phone));
                await settled(page);
                await closeStageCard(page, phone);
                await turnToStart(page, phone);
                const told = await page.locator(`${ROOT} .bk-story-pager`).textContent();
                expect(Object.values(RESULTS).filter(text => told.includes(text)), 'the roll is told in the story\'s own words').toHaveLength(1);
                await screenshot(page, info, `routes-roll-${size}`);
            } else {
                await follow(page, () => (asked ? answerForToby(page, phone) : playOne(page, phone, turn)));
                const told = await page.locator(`${ROOT} .bk-story-pager`).textContent();
                const heart = HEARTS.find(text => told.includes(text));
                if (heart && once('heart')) {
                    await settled(page);
                    await closeStageCard(page, phone);
                    await turnTo(page, phone, heart);
                    await screenshot(page, info, `routes-heart-${size}`);
                }
            }
        }
        expect([...shown].sort()).toEqual(['free time', 'heart', 'lock', 'roll', 'route']);

        const plate = page.locator(`${ROOT} .bk-ending-plate`);
        await expect(plate).toBeVisible({ timeout: 30000 });
        await expect(plate.locator('.bk-ending-title')).toHaveText('Both Names on the Door');
        await expect(plate.locator('.bk-ending-story')).toHaveText('Tobias \'Toby\' Penhallow\'s story');
        await expectWrittenEnding(page, STORY.endings.find(ending => ending.id === 'both-names-on-the-door').epilogueFacts);
        await plate.scrollIntoViewIfNeeded();
        await screenshot(page, info, `routes-ending-${size}`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await contrastProblems(page, { text: ['.bk-ending-story'] })).toEqual([]);
    });
}
