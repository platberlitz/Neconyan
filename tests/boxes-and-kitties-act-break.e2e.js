import path from 'node:path';
import { expect } from '@playwright/test';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToChoicesPage, openAccount, press } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { player } from './boxes-and-kitties-kamige-reader.js';
import { open } from './boxes-and-kitties-kamige-tellings.js';

// Work beside the story, such as a new lead or a summary, can move the campaign's count on after the act break is drawn.

for (const phone of [true, false]) {
    test(`one press is enough after a background note, at a chapter's end and in the story, on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone });
        await openKamige(page);
        await beginStory(page, 'Kneading You', phone);
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const overview = await (await page.request.get(new URL('/api/boxes-and-kitties/overview?kind=kamige', page.url()).href)).json();
        const { id } = overview.active[0];
        const run = open(root, id);
        playKamige(run, player(run.world, {}), { solve: true, tell: false, until: state => state.phase === 'awaiting-advance' });
        await page.goto(new URL(`/?neconyanView=kamige-maker&campaign=${id}`, page.url()).href);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await settled(page);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        await press(page, page.locator(`${ROOT} .bk-offer`).nth(1), phone);
        const chosen = await page.locator(`${ROOT} .bk-offer`).nth(1).getAttribute('data-advance-id');

        const answers = [];
        page.on('response', response => {
            const [, command] = /\/(advance|choose)$/.exec(new URL(response.url()).pathname) ?? [];
            if (command) answers.push([command, response.status()]);
        });
        // The note lands while the press is on its way, once for each kind of press.
        const noted = new Set();
        await page.route(url => /\/(advance|choose)$/.test(url.pathname), route => {
            const { pathname } = new URL(route.request().url());
            if (!noted.has(pathname)) {
                noted.add(pathname);
                const beside = open(root, id);
                beside.step(beside.state, [{ type: 'summary.updated', turn: beside.state.turn, data: { text: 'A note written beside the story.', throughTurn: beside.state.turn, source: 'model' } }]);
            }
            return route.continue();
        });
        const sent = page.waitForRequest(request => request.url().endsWith('/advance'));
        await press(page, page.locator(`${ROOT} .bk-advance-go`), phone);
        expect((await sent).postDataJSON().advanceId).toBe(chosen);
        await expect(page.locator(`${ROOT} .bk-act-break`)).toHaveCount(0, { timeout: 30000 });
        // The live events can turn the page before the answer itself is in.
        await expect.poll(() => answers).toEqual([['advance', 409], ['advance', 200]]);
        expect(open(root, id).state).toMatchObject({ act: 2, phase: 'awaiting-choice' });

        // An answer in the story comes through in the same way.
        await settled(page);
        answers.length = 0;
        await playOne(page, phone, 0);
        await expect.poll(() => answers.map(([name]) => name)).toEqual(['choose', 'choose']);
        expect(answers[0]).toEqual(['choose', 409]);
        expect(answers[1][1]).toBeLessThan(300);
    });
}
