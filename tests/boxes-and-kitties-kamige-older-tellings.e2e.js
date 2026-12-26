import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { carryPath, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { saveToSlot } from '../src/boxes-and-kitties/store/save-slots.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { finish, later, open } from './boxes-and-kitties-kamige-tellings.js';

// The same ending in two tellings: the Album leads to both, with the saves and the delete button of each.

const BAKERY = bundledKamige().entries['kneading-you'];
const ENDING = 'both-names-on-the-door';

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`the Album leads to every telling that found an ending on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const { title } = BAKERY.scenario;
        const place = page.locator(`${ROOT} .bk-album-kamige[data-kamige-id="${BAKERY.scenario.id}"]`);
        const older = place.locator('.bk-album-older');
        const show = async name => {
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `${name}-${size}`);
        };
        const liveId = async () => (await (await page.request.get(new URL('/api/boxes-and-kitties/overview?kind=kamige', page.url()).href)).json()).active[0].id;
        const album = async () => {
            await page.goto(new URL('/?neconyanView=kamige-maker', page.url()).href);
            await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 60000 });
            await press(page, page.locator(`${ROOT} .bk-album-open`), phone);
            await expect(page.locator(`${ROOT} .bk-album`)).toBeVisible();
        };

        await openKamige(page);
        await beginStory(page, title, phone);
        const first = await liveId();
        await saveToSlot(root, open(root, first), '1', { at: later() });
        finish(root, first, BAKERY, ENDING);
        await album();
        await expect(place.locator('.bk-album-ending')).toHaveCount(1);
        await expect(older).toHaveCount(0);

        // A second telling reaches the same ending.
        await press(page, place.locator('.bk-album-ending'), phone);
        await press(page, page.locator(`${ROOT} .bk-chronicle-restart`), phone);
        await press(page, page.locator('dialog.popup:has(#bk-restart-confirm) .popup-button-ok'), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);
        finish(root, await liveId(), BAKERY, ENDING);
        await album();
        await expect(older).toHaveText(['Also in telling 1']);
        for (const button of await place.locator('button.bk-album-ending').all()) expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
        await place.scrollIntoViewIfNeeded();
        await show('album-older');

        // The older game opens with its own save, and that save loads.
        await press(page, older, phone);
        await press(page, page.locator(`${ROOT} .bk-chronicle-load-save`), phone);
        await press(page, page.locator('#bk-saves .bk-save-slot[data-bk-slot="1"]'), phone);
        await press(page, page.locator('dialog.popup:has(#bk-load-confirm) .popup-button-ok'), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);

        // The older game alone is deleted; the newer one and the ending stay.
        await album();
        await press(page, older, phone);
        await press(page, page.locator(`${ROOT} .bk-chronicle-delete`), phone);
        await page.locator('#bk-delete-confirm .popup-input').fill(title);
        await press(page, page.locator('#bk-delete-confirm .popup-button-ok'), phone);
        await expect(page.locator('#bk-delete-confirm')).toHaveCount(0);
        await album();
        await expect(older).toHaveCount(0);
        await expect(place.locator('button.bk-album-ending')).toHaveCount(1);
        await press(page, place.locator('button.bk-album-ending'), phone);
        await expect(page.locator(`${ROOT} .bk-chronicle-restart`)).toBeVisible();

        // A damaged record is told in its own place, and opens again once it is whole.
        const file = carryPath(root, BAKERY.scenario.id);
        const whole = fs.readFileSync(file, 'utf8');
        fs.writeFileSync(file, whole.slice(0, 40));
        await album();
        await expect(place).toContainText('Couldn\'t open the Album. Nothing in it has been lost. Try again.');
        await place.scrollIntoViewIfNeeded();
        await show('album-damaged');
        fs.writeFileSync(file, whole);
        await press(page, place.getByRole('button', { name: 'Try again' }), phone);
        await expect(place.locator('button.bk-album-ending')).toHaveCount(1);

        // When trying again does not help, it can be rebuilt from the finished games still there.
        const broken = whole.slice(0, 40);
        fs.writeFileSync(file, broken);
        await album();
        const rebuild = place.getByRole('button', { name: 'Rebuild this Album' });
        await expect(rebuild).toHaveCount(0);
        await press(page, place.getByRole('button', { name: 'Try again' }), phone);
        await expect(rebuild).toBeVisible();
        expect((await rebuild.boundingBox()).height).toBeGreaterThanOrEqual(44);
        await place.scrollIntoViewIfNeeded();
        await show('album-rebuild');
        await press(page, rebuild, phone);
        const question = page.locator('dialog.popup:has(#bk-rebuild-confirm), #bk-rebuild-confirm').first();
        await expect(question).toContainText('Rebuild this Album from the finished games still on this device?');
        await expect(question).toContainText('Anything found in games you\'ve deleted won\'t come back. The damaged file is kept.');
        await screenshot(page, info, `album-rebuild-question-${size}`);
        await press(page, question.getByRole('button', { name: 'Rebuild this Album' }), phone);
        await expect(place.locator('button.bk-album-ending')).toHaveCount(1);
        const aside = fs.readdirSync(path.dirname(file)).filter(name => name.startsWith('carry.damaged-'));
        expect(aside.map(name => fs.readFileSync(path.join(path.dirname(file), name), 'utf8'))).toEqual([broken]);
    });
}
