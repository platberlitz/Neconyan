import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { saveCampaignAsset } from '../src/boxes-and-kitties/art/store.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToChoicesPage, layoutProblems, openAccount, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, expectWrittenEnding, openKamige, settled, turnTo } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { player } from './boxes-and-kitties-kamige-reader.js';
import { finish, open, playToLastCard, stop } from './boxes-and-kitties-kamige-tellings.js';

// The Album and later tellings (milestone V8). Whole tellings are written into the account;
// every new one is begun, and the endings that matter are reached, on the page.

const { 'kneading-you': BAKERY, 'twelve-for-supper': SUPPER } = bundledKamige().entries;
const CHOICES = `${ROOT} .bk-page--choices`;
const PICTURE = new URL('../public/img/ai4.png', import.meta.url);
const endingOf = (story, id) => story.world.sealed.endings.find(ending => ending.id === id);

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`earlier tellings are kept, remembered and forgotten on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { page } = await openAccount(app, { phone });
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const entry = story => page.locator(`${ROOT} .bk-album-kamige[data-kamige-id="${story.scenario.id}"]`);
        const show = async name => {
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `${name}-${size}`);
        };
        const liveId = async () => (await (await page.request.get(new URL('/api/boxes-and-kitties/overview?kind=kamige', page.url()).href)).json()).active[0].id;
        const hall = async () => {
            await page.goto(new URL('/?neconyanView=kamige-maker', page.url()).href);
            await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 60000 });
        };
        const table = async id => {
            await page.goto(new URL(`/?neconyanView=kamige-maker&campaign=${id}`, page.url()).href);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
            await settled(page);
            await closeStageCard(page, phone);
        };
        const again = async story => {
            await hall();
            await press(page, page.locator(`${ROOT} .bk-spine`).filter({ hasText: story.scenario.title }), phone);
            await press(page, page.locator(`${ROOT} .bk-chronicle-restart`), phone);
            await press(page, page.locator('dialog.popup:has(#bk-restart-confirm) .popup-button-ok'), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await settled(page);
            return liveId();
        };
        const lastCard = async (id, story, ending) => {
            const card = playToLastCard(root, id, story, ending);
            await table(id);
            await goToChoicesPage(page, phone);
            await press(page, page.locator(`${CHOICES} .bk-plaque`).filter({ hasText: card.text }).first(), phone);
            await expect(page.locator(`${ROOT} .bk-ending-title`)).toHaveText(endingOf(story, ending).title, { timeout: 30000 });
            await expectWrittenEnding(page, endingOf(story, ending).epilogueFacts);
        };

        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-album-open`), phone);
        await expect(page.locator(`${ROOT} .bk-album`)).toContainText('Nothing here yet. Finish a kamige, and its ending will be waiting for you.');
        await show('album-empty');
        await press(page, page.locator(`${ROOT} .bk-back`), phone);

        // Toby's story, ended on the page, opens Noor's.
        await beginStory(page, BAKERY.scenario.title, phone);
        const first = await liveId();
        saveCampaignAsset(root, first, { bytes: fs.readFileSync(PICTURE), label: 'The first loaf', moment: { key: 't4-embrace', kind: 'embrace' } });
        await lastCard(first, BAKERY, 'a-very-good-reference');
        const note = page.locator(`${ROOT} .bk-ending-album`);
        await expect(note).toContainText('Added to your Album.');
        await expect(note).toContainText('Opens in your next telling');
        await note.scrollIntoViewIfNeeded();
        await show('ending-opens');

        await hall();
        const row = page.locator(`${ROOT} .bk-spine-wrap`);
        await expect(row).toHaveCount(1);
        await expect(row).toContainText('1 ending found: A Very Good Reference');
        await row.scrollIntoViewIfNeeded();
        await show('hall-row');
        const many = await row.evaluate((node, names) => {
            const found = node.querySelector('.bk-spine-found');
            const [text, width] = [found.textContent, node.offsetWidth];
            found.textContent = `${names.length} endings found: ${names.join(', ')}`;
            const card = node.querySelector('.bk-spine');
            const result = { wider: node.offsetWidth - width, cut: card.scrollWidth > card.clientWidth || card.scrollHeight > card.clientHeight };
            found.textContent = text;
            return result;
        }, BAKERY.world.sealed.endings.map(ending => ending.title));
        expect(many, 'every ending found wraps inside the card').toEqual({ wider: 0, cut: false });
        const opener = row.locator('.bk-spine-album');
        expect((await opener.boundingBox()).height).toBeGreaterThanOrEqual(44);
        await press(page, opener, phone);
        await expect(entry(BAKERY).locator('.bk-album-count')).toHaveText('1 of 8');
        await expect(entry(BAKERY).locator('.bk-album-opens')).toHaveText('Opens in your next telling');
        await expect(entry(BAKERY).locator('img')).toHaveCount(1);
        await expect(entry(BAKERY).locator('img')).toHaveJSProperty('complete', true);
        const words = await page.locator(`${ROOT} .bk-album`).innerText();
        for (const ending of BAKERY.world.sealed.endings.filter(({ id }) => id !== 'a-very-good-reference')) expect(words).not.toContain(ending.title);
        for (const box of await page.locator(`${ROOT} .bk-album button`).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
        await show('album-opens');
        await press(page, entry(BAKERY).locator('.bk-album-ending'), phone);
        await expect(page.locator(`${ROOT} .bk-chronicle-restart`)).toBeVisible({ timeout: 30000 });

        // The next telling remembers, and Noor can be chosen.
        const second = await again(BAKERY);
        await turnTo(page, phone, 'You remember that, although this is your first night.');
        await show('remembered-kneading-you');
        if (phone) await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab="journal"]`), phone);
        // On a desktop the Journal stands beside the story, and its notes are one of its pages.
        await expect(page.locator(`${ROOT} .bk-log-body, ${ROOT} #bk-log-body`).first()).toBeVisible();
        const notes = page.locator(`${ROOT} .bk-log-tab[data-bk-log-tab="notes"]`);
        if (await notes.isVisible()) await press(page, notes, phone);
        await expect(page.locator(`${ROOT} .bk-jr-earlier`)).toContainText('From an earlier telling');
        await page.locator(`${ROOT} .bk-jr-earlier`).scrollIntoViewIfNeeded();
        await show('journal-earlier');
        const run = open(root, second);
        playKamige(run, player(run.world, { npc: 'noor-castellan' }), { solve: true, until: state => state.kamige.scene?.kind === 'route-lock' && state.choices.offered.some(card => card.decision) });
        await table(second);
        await goToChoicesPage(page, phone);
        const noor = page.locator(`${CHOICES} .bk-plaque`).filter({ hasText: 'Noor' });
        await expect(noor).toBeEnabled();
        await noor.scrollIntoViewIfNeeded();
        await show('noor-open');
        await lastCard(second, BAKERY, 'declared-interest');

        // The mystery: once cut short, then the two stories whose facts its true ending needs.
        await hall();
        await beginStory(page, SUPPER.scenario.title, phone);
        stop(root, await liveId(), 'health');
        await hall();
        await press(page, page.locator(`${ROOT} .bk-album-open`), phone);
        await expect(entry(SUPPER)).toContainText('Ended early');
        await expect(entry(SUPPER)).toContainText('The Last Page');
        await expect(entry(SUPPER)).toContainText('No endings yet. The first one is the hardest to avoid.');
        await entry(SUPPER).scrollIntoViewIfNeeded();
        await show('album-early');
        finish(root, await again(SUPPER), SUPPER, 'two-tickets-out');
        finish(root, await again(SUPPER), SUPPER, 'an-empty-grave');
        const fourth = await again(SUPPER);
        await turnTo(page, phone, 'You did come early.');
        await show('remembered-twelve-for-supper');
        await lastCard(fourth, SUPPER, 'thirteen-for-supper');
        await page.locator(`${ROOT} .bk-ending-plate`).scrollIntoViewIfNeeded();
        await show('true-ending');

        await hall();
        await press(page, page.locator(`${ROOT} .bk-album-open`), phone);
        await expect(entry(BAKERY).locator('.bk-album-count')).toHaveText('2 of 8');
        await expect(entry(SUPPER).locator('.bk-album-count')).toHaveText('3 of 7');
        await expect(entry(BAKERY).locator('img'), 'one moment, over two tellings').toHaveCount(1);
        await show('album-partly');
        const forget = entry(SUPPER).locator('.bk-album-forget');
        await press(page, forget, phone);
        const asked = page.locator('#bk-forget-confirm');
        await expect(asked).toContainText('Forget your earlier tellings of \'Twelve for Supper\'?');
        await expect(asked.locator('.popup-button-cancel')).toBeFocused();
        await show('forget-question');
        await press(page, asked.locator('.popup-button-cancel'), phone);
        await expect(asked).toHaveCount(0);
        await press(page, forget, phone);
        await press(page, asked.locator('.popup-button-ok'), phone);
        await expect(page.locator(`${ROOT} .bk-album-status`)).toHaveText('Forgotten. \'Twelve for Supper\' will start as if you\'d never met.');
        await expect(entry(SUPPER).locator('.bk-album-count')).toHaveCount(0);
        await expect(entry(BAKERY).locator('.bk-album-count')).toHaveText('2 of 8');
    });
}
