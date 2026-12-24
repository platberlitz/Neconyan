import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, chooseBest, goToChoicesPage, layoutProblems, openAccount, press, screenshot, tableState, takeAdvance } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, expectWrittenEnding, faceAndWords, follow, openKamige, phase, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

// How the two written stories end on the page (milestone V6): one to its last scene, both cut short.

test.describe.configure({ mode: 'serial' });

const fileOf = id => JSON.parse(fs.readFileSync(new URL(`../default/content/boxes-and-kitties/kamige/${id}.json`, import.meta.url), 'utf8')).kamige;
const CHOICES = `${ROOT} .bk-page--choices`;

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`Twelve for Supper is read to a written ending on ${size}`, async ({ app }, info) => {
        test.setTimeout(480000);
        const { page } = await openAccount(app, { phone });
        await openKamige(page);
        await beginStory(page, 'Twelve for Supper', phone);
        const own = page.locator(`${CHOICES} .bk-plaque-plain`, { hasText: 'Stay in the guest room' });
        const costly = page.locator(`${CHOICES} .bk-plaque-plain:not([disabled])`, { hasText: 'Put Rumia\'s invitation into her hands' });
        const warned = 'Tonight you will choose where to sleep, and that decides whose story you follow.';
        let chosen = false;
        let warning = false;
        for (let turn = 0; turn < 260; turn++) {
            if ((await tableState(page)).view !== 'table') break;
            await settled(page);
            await closeStageCard(page, phone);
            if (await phase(page) === 'awaiting-advance') {
                await takeAdvance(page, phone);
                continue;
            }
            warning ||= (await page.locator(`${ROOT} .bk-story-pager`).textContent()).includes(warned);
            await goToChoicesPage(page, phone);
            if (!chosen && await own.count()) {
                chosen = true;
                expect(warning, 'the scene before said what is coming').toBe(true);
                await expect(page.locator(CHOICES)).toContainText('This choice decides whose story you follow.');
                await expect(page.locator(`${ROOT} .bk-strip-turn-cap`), 'its chapters end with their scenes').toHaveCount(0);
                await screenshot(page, info, `twelve-lock-${size}`);
                if (!phone) expect((await faceAndWords(page)).over, 'the route question leaves the face clear').toEqual([]);
                await follow(page, () => press(page, own, phone));
                continue;
            }
            if (await costly.count()) {
                await follow(page, () => press(page, costly, phone));
                continue;
            }
            const plain = await page.locator(`${CHOICES} :is(.bk-plaque-plain, .bk-talk-chip, .bk-talk-leave, .bk-hearing)`).count();
            if (plain) {
                await follow(page, () => playOne(page, phone, turn));
                continue;
            }
            const line = page.locator(`${ROOT} .bk-topbar-meta`).first();
            const before = await line.textContent();
            await chooseBest(page, phone);
            await expect.poll(async () => (await tableState(page)).view !== 'table' || await line.textContent() !== before, { timeout: 30000 }).toBe(true);
        }
        expect(chosen).toBe(true);
        const title = await page.locator(`${ROOT} .bk-ending-title`).textContent({ timeout: 30000 });
        const ending = fileOf('twelve-for-supper').endings.find(entry => entry.title === title);
        expect(ending?.when.all[0], title).toEqual({ route: 'own' });
        await expectWrittenEnding(page, ending.epilogueFacts);
        await page.locator(`${ROOT} .bk-ending-plate`).scrollIntoViewIfNeeded();
        await screenshot(page, info, `twelve-ending-${size}`);
        expect(await layoutProblems(page)).toEqual([]);
    });

    test(`both stories stop early in their own words on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const stops = [
            ['kneading-you', 'Kneading You', 'resolve', { type: 'resolve', value: -99, source: 'nerve' }, /^Broken by .+, turn \d+$/],
            ['twelve-for-supper', 'Twelve for Supper', 'health', { type: 'health', value: -99, source: 'physical' }, /^Killed by .+, turn \d+$/],
        ];
        for (const [id, title, how, effect, cause] of stops) {
            await openKamige(page);
            await beginStory(page, title, phone);
            // The next choice finds the meter empty, as a bad roll would have left it.
            const row = (await (await page.request.get(new URL('/api/boxes-and-kitties/overview?kind=kamige', page.url()).href)).json()).active.at(-1);
            const loaded = loadCampaign(root, row.id);
            commitEvents(root, row.id, loaded.state, [{ type: 'effects.applied', turn: loaded.state.turn, data: { effects: [effect], stage: 'outcome' } }], { at: new Date().toISOString(), campaign: loaded.campaign });
            await page.goto(new URL(`/?neconyanView=kamige-maker&campaign=${row.id}`, page.url()).href);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
            await settled(page);
            await goToChoicesPage(page, phone);
            await press(page, page.locator(`${CHOICES} .bk-talk-chip`).first(), phone);
            const early = fileOf(id).earlyEndings[how];
            await expect(page.locator(`${ROOT} .bk-ending-title`)).toHaveText(early.title, { timeout: 30000 });
            await expect(page.locator(`${ROOT} .bk-ending-cause`)).toHaveText(cause);
            await expectWrittenEnding(page, early.lines);
            await screenshot(page, info, `early-${id}-${size}`);
            await press(page, page.locator(`${ROOT} .bk-back`), phone);
        }
    });
}
