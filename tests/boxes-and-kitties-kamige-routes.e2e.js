import fs from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, chooseBest, contrastProblems, goToChoicesPage, layoutProblems, openAccount, press, screenshot, tableState, takeAdvance } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, follow, openKamige, phase, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Routes (milestone V6): free time, the choice that decides whose story is followed, and the ending of that story.

test.describe.configure({ mode: 'serial' });

const TOBY = 'tobias-toby-penhallow';
const { kamige: STORY } = JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/kneading-you.json', import.meta.url), 'utf8'));
const LIKES = new Set(STORY.people[TOBY].likes);

/** What an answer is worth to Toby, by the words on its card. */
const WORTH = new Map(STORY.chart.scenes.flatMap(scene => scene.decisions ?? []).flatMap(({ options }) => options).map(option => [
    option.label,
    (option.effects ?? []).filter(effect => effect.npc === TOBY).reduce((sum, effect) => sum + effect.amount, 0)
        + (option.tags ?? []).filter(tag => LIKES.has(tag)).length,
]));

const CHOICES = `${ROOT} .bk-page--choices`;
const ANSWER = `${CHOICES} .bk-plaque-plain[data-bk-kind="decision"]:not([disabled])`;

async function answerForToby(page, phone) {
    const labels = (await page.locator(ANSWER).allInnerTexts()).map(text => text.trim());
    const worth = labels.map(label => WORTH.get(label) ?? 0);
    return press(page, page.locator(ANSWER).nth(worth.indexOf(Math.max(...worth))), phone);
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
                expect(await layoutProblems(page)).toEqual([]);
            }
            if (asked && scene.kind === 'route-lock' && once('lock')) {
                expect(route, 'nothing is settled before the answer').toBeNull();
                await expect(page.locator(CHOICES)).toContainText('This choice decides whose story you follow.');
                await expect(page.locator(`${CHOICES} .bk-route-closed`)).toHaveText('Noor\'s own story is closed this time. It opens in a later telling, after you finish the story of one of these people: Toby, Billie.');
                await screenshot(page, info, `routes-lock-${size}`);
                expect(await layoutProblems(page)).toEqual([]);
                expect(await contrastProblems(page, { text: ['.bk-route-closed'] })).toEqual([]);
                await open('bonds');
                await expect(bonds).toContainText('\'Second Apron\', during \'Snow on the Line\'');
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
                const line = page.locator(`${ROOT} .bk-topbar-meta`).first();
                const before = await line.textContent();
                await chooseBest(page, phone);
                await expect.poll(async () => (await tableState(page)).view !== 'table' || await line.textContent() !== before, { timeout: 30000 }).toBe(true);
            } else {
                await follow(page, () => (asked ? answerForToby(page, phone) : playOne(page, phone, turn)));
            }
        }
        expect([...shown]).toEqual(['free time', 'lock', 'route']);

        const plate = page.locator(`${ROOT} .bk-ending-plate`);
        await expect(plate).toBeVisible({ timeout: 30000 });
        await expect(plate.locator('.bk-ending-title')).toHaveText('Both Names on the Door');
        await expect(plate.locator('.bk-ending-story')).toHaveText('Tobias \'Toby\' Penhallow\'s story');
        await plate.scrollIntoViewIfNeeded();
        await screenshot(page, info, `routes-ending-${size}`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(await contrastProblems(page, { text: ['.bk-ending-story'] })).toEqual([]);
    });
}
