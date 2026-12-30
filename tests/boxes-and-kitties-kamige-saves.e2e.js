/* global document, getComputedStyle, window, MutationObserver */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { listLiveCampaignIds } from '../src/boxes-and-kitties/store/campaign-store.js';
import { featureRoot, kamigeSlotsDir } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToChoicesPage, layoutProblems, openAccount, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, follow, openKamige, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Saving, loading and skipping in a kamige, by hand (milestone V7).

test.describe.configure({ mode: 'serial' });

const SAVES = '#bk-saves';
const slot = (page, id) => page.locator(`${SAVES} [data-bk-slot="${id}"]`);
const meta = page => page.locator(`${ROOT} .bk-topbar-meta`).first();
const asked = page => page.locator('#bk-load-confirm').last();
const record = process.env.NECONYAN_BK_SCREENS_DIR;

async function openMenu(page, phone, item) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} ${item}`), phone);
}

/** The buttons of the dialog on top: the last one opened. */
const answer = (page, phone, name) => press(page, page.locator('dialog.popup[open]').last().getByRole('button', { name, exact: true }), phone);

const smallTargets = page => page.locator(`${SAVES} button`).evaluateAll(nodes => nodes
    .map(node => ({ slot: node.dataset.bkSlot ?? node.getAttribute('aria-label'), box: node.getBoundingClientRect() }))
    .filter(({ box }) => box.width < 44 || box.height < 44)
    .map(({ slot: name }) => name));

async function toFirstPage(page, phone) {
    const back = page.locator(`${ROOT} .bk-pager-prev`);
    for (let turned = 0; turned < 40 && await back.isEnabled(); turned++) await press(page, back, phone);
}

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`a kamige is saved, loaded, skipped and given up on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const viewport = phone ? { width: 393, height: 852 } : { width: 1280, height: 900 };
        const { page } = await openAccount(app, { phone, contextOptions: record ? { recordVideo: { dir: `${record}/video-${size}`, size: viewport } } : {} });
        const filmed = Date.now();
        await openKamige(page);
        const campaignId = await beginStory(page, 'Kneading You', phone);
        await settled(page);
        await closeStageCard(page, phone);
        const skip = page.locator(`${ROOT} .bk-reader-skip`);
        await expect(skip, 'nothing has been read before').toBeHidden();
        const started = await meta(page).textContent();

        // The list, empty and then filled.
        await openMenu(page, phone, '.bk-menu-save-once');
        await expect(page.locator(`${SAVES} .bk-save-slot`)).toHaveCount(20);
        await screenshot(page, info, `saves-empty-${size}`);
        expect(await smallTargets(page)).toEqual([]);
        await press(page, slot(page, '1'), phone);
        await expect(page.locator(`${SAVES} .bk-saves-status`)).toHaveText('Saved. You can load it any time, even after the story ends.');
        // What the list says stands clear of the slots, and the slots fade where they go on.
        const slots = page.locator(`${SAVES} .bk-saves-list`);
        const clear = () => page.evaluate(saves => {
            const box = selector => document.querySelector(selector).getBoundingClientRect();
            const list = box(`${saves} .bk-saves-list`);
            return box(`${saves} .bk-saves-status`).bottom <= list.top && list.bottom <= box('dialog.popup:has(#bk-saves) .popup-button-ok').top;
        }, SAVES);
        await expect(slots).toHaveAttribute('data-bk-more', 'below');
        expect(await clear()).toBe(true);
        await screenshot(page, info, `saves-saved-${size}`);
        await slots.evaluate(node => { node.scrollTop = node.scrollHeight; });
        await expect(slots).toHaveAttribute('data-bk-more', 'above');
        expect(await clear()).toBe(true);
        await expect(slot(page, '20')).toBeInViewport({ ratio: 1 });
        await screenshot(page, info, `saves-last-slot-${size}`);
        await slots.evaluate(node => { node.scrollTop = 0; });
        await expect(slot(page, '1')).toContainText('Chapter 1');
        for (let next = 2; next <= 20; next++) {
            await slot(page, String(next)).click();
            await expect(slot(page, String(next))).toContainText('Chapter 1');
        }
        await screenshot(page, info, `saves-full-${size}`);
        expect(await smallTargets(page)).toEqual([]);

        // A full place asks first, and Cancel leaves it.
        const stamp = await slot(page, '1').textContent();
        await press(page, slot(page, '1'), phone);
        await expect(asked(page)).toHaveText('Replace this save?What was in the slot is gone after this.');
        await screenshot(page, info, `saves-replace-${size}`);
        await answer(page, phone, 'Cancel');
        await expect(slot(page, '1')).toHaveText(stamp);
        await press(page, page.locator(`${SAVES} .bk-save-delete`).last(), phone);
        await answer(page, phone, 'Delete');
        await expect(slot(page, '20')).toContainText('Empty');
        await answer(page, phone, 'Close');

        // A list damaged on disk says so, and the game stays open behind it.
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const index = path.join(kamigeSlotsDir(root, listLiveCampaignIds(root)[0]), 'index.json');
        const whole = fs.readFileSync(index, 'utf8');
        fs.writeFileSync(index, whole.slice(0, 100));
        for (const [item, name] of [['.bk-menu-load-save', 'load'], ['.bk-menu-save-once', 'save']]) {
            await openMenu(page, phone, item);
            await expect(page.locator(`${SAVES} .bk-saves-status`)).toHaveText('The saves of this kamige cannot be read. They are kept on this device, and saving again starts a new list.');
            await expect(page.locator(SAVES)).not.toContainText('There is no save yet.');
            await screenshot(page, info, `saves-damaged-${name}-${size}`);
            await answer(page, phone, 'Close');
        }
        fs.writeFileSync(index, whole);

        for (let turn = 0; turn < 3; turn++) {
            await follow(page, () => playOne(page, phone, turn), campaignId);
            await settled(page);
        }
        const moved = await meta(page).textContent();
        await expect(meta(page)).not.toHaveText(started);

        await page.route('**/api/boxes-and-kitties/overview*', async route => {
            const response = await route.fetch();
            const overview = await response.json();
            overview.parked = [...(overview.parked ?? []), ...overview.active];
            overview.active = [];
            await route.fulfill({ response, json: overview });
        }, { times: 1 });
        await press(page, page.locator(`${ROOT} .bk-back`), phone);
        const hallRow = page.locator(`${ROOT} .bk-card-row`).filter({ has: page.locator('.bk-card-load-save') });
        const card = hallRow.locator('.bk-card');
        const activate = hallRow.locator('.bk-card-resume');
        const load = hallRow.locator('.bk-card-load-save');
        const remove = hallRow.locator('.bk-card-delete');
        await expect(remove).toBeVisible();
        await expect(activate).toBeVisible();
        const [cardBox, activateBox, loadBox, removeBox] = await Promise.all([card, activate, load, remove].map(control => control.boundingBox()));
        expect(removeBox.x).toBeGreaterThanOrEqual(loadBox.x + loadBox.width);
        expect(loadBox.x).toBeGreaterThanOrEqual(activateBox.x + activateBox.width);
        expect(activateBox.x).toBeGreaterThanOrEqual(cardBox.x + cardBox.width);
        expect(removeBox.width).toBe(44);
        expect(loadBox.width).toBe(44);
        expect(Math.max(activateBox.y, loadBox.y, removeBox.y)).toBeLessThan(cardBox.y + cardBox.height);
        await screenshot(page, info, `hall-waiting-save-actions-${size}`);
        await press(page, card, phone);
        await expect(meta(page)).toHaveText(moved);

        // Loading goes straight from table to table: the Hall never shows on the way.
        // This account has no downloaded art, so one place is given a picture to show how it stands.
        await page.route('**/saves', async route => {
            const response = await route.fetch();
            const shelf = await response.json();
            shelf.slots.find(entry => entry.slot === '1').saved.picture = '/img/boxes-and-kitties/core/bg-cm-tea-shop.webp';
            await route.fulfill({ response, json: shelf });
        }, { times: 1 });
        await openMenu(page, phone, '.bk-menu-load-save');
        await expect(slot(page, '1')).toBeVisible();
        await expect.poll(() => slot(page, '1').locator('img').evaluate(node => node.naturalWidth)).toBeGreaterThan(0);
        await screenshot(page, info, `saves-load-list-${size}`);
        await press(page, slot(page, '1'), phone);
        await expect(asked(page)).toHaveText('Load this save?Where you are now is kept as \'Before your last load\'. A roll already made stays the same.');
        await screenshot(page, info, `saves-load-question-${size}`);
        await page.evaluate(() => {
            window.bkHallSeen = false;
            new MutationObserver(() => { window.bkHallSeen ||= Boolean(document.querySelector('#bk-root .bk-hall')); })
                .observe(document.getElementById('bk-root'), { childList: true, subtree: true });
        });
        await answer(page, phone, 'Load save');
        await expect(meta(page)).toHaveText(started, { timeout: 30000 });
        await settled(page);
        expect(await page.evaluate(() => window.bkHallSeen)).toBe(false);
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);

        // What was read is passed over, up to the choice, which stays the player's.
        await toFirstPage(page, phone);
        await expect(skip).toBeVisible();
        const row = await page.locator(`${ROOT} .bk-reader > button:visible`).evaluateAll(nodes => nodes.map(node => {
            const box = node.getBoundingClientRect();
            return { top: Math.round(box.top), tall: box.height >= 44, wide: box.width >= 44, whole: node.scrollWidth <= node.clientWidth + 1 };
        }));
        expect(row).toEqual(row.map(() => ({ top: row[0].top, tall: true, wide: true, whole: true })));
        expect(row).toHaveLength(4);
        await screenshot(page, info, `skip-offered-${size}`);
        if (record) console.log(`skip ${size} at ${(Date.now() - filmed) / 1000}`);
        await page.waitForTimeout(700);
        await press(page, skip, phone);
        await expect(page.locator(`${ROOT} .bk-announce`).first()).toHaveText('Stopped at a choice.', { timeout: 15000 });
        await expect(page.locator(`${ROOT} .bk-page--choices[data-bk-active="true"]`)).toBeVisible();
        await expect(skip).toBeHidden();
        await expect(meta(page), 'no choice was made').toHaveText(started);
        await page.waitForTimeout(700);
        await screenshot(page, info, `skip-stopped-${size}`);

        // A second press stops it on the way.
        await toFirstPage(page, phone);
        await skip.dblclick({ delay: 0 });
        await expect(page.locator(`${ROOT} .bk-announce`).first()).toHaveText('Skip stopped.');
        expect(await layoutProblems(page)).toEqual([]);

        // The place left by the load is kept, and leads back.
        await openMenu(page, phone, '.bk-menu-load-save');
        await expect(slot(page, 'before')).toContainText('Before your last load');
        await press(page, slot(page, 'before'), phone);
        await answer(page, phone, 'Load save');
        await expect(meta(page)).toHaveText(moved, { timeout: 30000 });
        await settled(page);

        await openMenu(page, phone, '.bk-forfeit');
        const giveUp = page.locator('dialog.popup[open]').last();
        await expect(giveUp).toContainText('Give up this kamige?');
        await expect(giveUp).toContainText('This telling ends here and goes to the Hall of Records. Your saves stay, so you can load one afterwards and carry on from there. What you\'ve learned comes with you into the next telling.');
        await screenshot(page, info, `give-up-${size}`);
        await answer(page, phone, 'Give up');
        await expect(page.locator(`${ROOT} .bk-finished`)).toHaveText('This story is finished. You can read it, load a save or start a new telling.', { timeout: 30000 });
        // Play again starts a new telling, also when the Hall is full and a game has to wait.
        const again = page.locator('dialog.popup[open]').last();
        const overview = '**/api/boxes-and-kitties/overview*';
        for (const full of [false, true]) {
            if (full) {
                await page.route(overview, async route => {
                    const response = await route.fetch();
                    const body = await response.json();
                    await route.fulfill({ response, json: { ...body, othersActive: 0, limits: { ...body.limits, maxActiveCampaigns: 1 }, active: [{ id: 'waitinggame000000000', title: 'Twelve for Supper', turn: 3, status: 'active' }] } });
                });
            }
            await press(page, page.locator(`${ROOT} .bk-restart-btn`), phone);
            await expect(again).toContainText('Play this kamige again?');
            if (full) {
                await expect(again.locator('legend')).toHaveText('Which game should wait?');
                await expect(again.locator('.bk-park-chooser-note')).toHaveText('All active slots are full. Pick one game to park in Waiting; its turns stay safe and you can resume it later.');
            }
            const start = again.getByRole('button', { name: full ? 'Park & start a new telling' : 'Start a new telling', exact: true });
            await expect(start).toBeVisible();
            expect(await start.evaluate(node => {
                const words = document.createRange();
                words.selectNodeContents(node);
                const [text, box] = [words.getBoundingClientRect(), node.getBoundingClientRect()];
                return { fits: text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom, inWindow: box.left >= 0 && box.right <= window.innerWidth, tall: box.height >= 44 };
            })).toEqual({ fits: true, inWindow: true, tall: true });
            await screenshot(page, info, `play-again-${full ? 'full-' : ''}${size}`);
            await answer(page, phone, 'Cancel');
        }
        await page.unroute(overview);
        await press(page, page.locator(`${ROOT} .bk-load-save-btn`), phone);
        await press(page, slot(page, '1'), phone);
        await expect(asked(page)).toHaveText('Load this save?The ending you reached is kept. A roll already made stays the same.');
        await screenshot(page, info, `saves-ended-question-${size}`);
        const [loadedSave] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && /\/api\/boxes-and-kitties\/campaigns\/[^/]+\/load$/.test(new URL(response.url()).pathname)),
            answer(page, phone, 'Load save'),
        ]);
        expect(loadedSave.ok()).toBe(true);
        const activeId = (await loadedSave.json()).id;
        expect(activeId).toBeTruthy();
        await expect(meta(page)).toHaveText(started, { timeout: 30000 });
        await settled(page);
        await goToChoicesPage(page, phone);
        await openMenu(page, phone, '.bk-menu-load-save');
        await expect(slot(page, '1')).toBeVisible();
        await answer(page, phone, 'Close');

        // A fresh page on the Hall has not loaded the kamige sheet yet: Load save must load it into the popup.
        await page.reload();
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openKamige(page);
        await expect(page.locator('#bk-kamige-stylesheet')).toHaveCount(0);
        const longTitle = 'Brass Seal in the Rain and a Very Long Unbroken Turn of Phrase '.repeat(2) + 'WithoutAnySpacesAtAllForWrapping';
        const hallCard = page.locator(`${ROOT} .bk-card[data-campaign-id="${activeId}"]`);
        const hallLoad = page.locator(`${ROOT} .bk-card-load-save[data-load-save-campaign-id="${activeId}"]`);
        await expect(hallCard).toBeVisible();
        await expect(hallLoad).toHaveCount(1);
        let savesCall = null;
        await page.route(/\/api\/boxes-and-kitties\/campaigns\/[^/]+\/saves$/, async route => {
            savesCall = { method: route.request().method(), url: route.request().url(), status: 0 };
            const response = await route.fetch();
            savesCall.status = response.status();
            const shelf = await response.json();
            const entry = shelf.slots?.find(entry => entry.slot === '1');
            if (!entry?.saved) throw new Error('The seeded save is missing from the response.');
            entry.saved.sceneTitle = longTitle;
            await route.fulfill({ response, json: shelf });
        }, { times: 1 });
        await press(page, hallLoad, phone);
        await expect(page.locator(`dialog.popup[open] ${SAVES}`)).toBeVisible();
        await expect(page.locator('#bk-kamige-stylesheet')).toHaveCount(1);
        expect(savesCall).toBeTruthy();
        expect(savesCall.method).toBe('GET');
        expect(savesCall.status).toBe(200);
        expect(new URL(savesCall.url).pathname).toBe(`/api/boxes-and-kitties/campaigns/${activeId}/saves`);
        const layout = await page.evaluate(() => {
            const dialogNode = document.querySelector('dialog.popup[open]');
            const slotNode = dialogNode.querySelector('#bk-saves [data-bk-slot="1"]');
            const rowNode = slotNode?.closest('li');
            const binNode = [...(rowNode?.children ?? [])].find(node => node.classList.contains('bk-save-delete'));
            const rows = [...dialogNode.querySelectorAll('#bk-saves li')].map(li => {
                const control = [...li.children].find(node => node.classList.contains('bk-save-slot'));
                const bin = [...li.children].find(node => node.classList.contains('bk-save-delete'));
                return control ? { slot: control.dataset.bkSlot, paired: bin?.parentElement === li, label: bin?.getAttribute('aria-label') || '' } : null;
            }).filter(Boolean);
            const copy = slotNode.querySelector('.bk-save-copy');
            const [label, scene, date] = [...copy.children];
            const box = node => node.getBoundingClientRect();
            const dialog = box(dialogNode);
            const row = box(rowNode);
            const main = box(slotNode);
            const picture = box(slotNode.querySelector('.bk-save-picture'));
            const text = box(copy);
            const bin = box(binNode);
            const insideText = child => child.left >= text.left - 1 && child.right <= text.right + 1 && child.right <= main.right - 1;
            const insideDialog = child => child.left >= dialog.left - 1 && child.right <= dialog.right + 1;
            return {
                flex: getComputedStyle(slotNode).display,
                column: getComputedStyle(copy).flexDirection,
                wrap: getComputedStyle(scene).flexWrap,
                separate: box(label).bottom <= box(scene).top + 1 && box(scene).bottom <= box(date).top + 1,
                textInside: insideText(box(label)) && insideText(box(scene)) && insideText(box(date)),
                sceneWraps: box(scene).height > box(scene.firstElementChild).height + 4,
                slots: rows.map(item => item.slot),
                rowsPaired: rows.length > 0 && rows.every(item => item.paired && item.label.startsWith('Delete ')),
                slotInsideDialog: insideDialog(main) && slotNode.scrollWidth <= slotNode.clientWidth + 1,
                rowInsideDialog: insideDialog(row),
                binInsideDialog: insideDialog(bin),
                dialogFits: dialogNode.scrollWidth <= dialogNode.clientWidth + 1 && dialog.left >= -1 && dialog.right <= window.innerWidth + 1,
                pictureLeft: picture.left >= main.left && text.left >= picture.right,
                deleteBeside: bin.left >= main.right && bin.width >= 44 && bin.height >= 44,
                deleteLabel: binNode.getAttribute('aria-label'),
                loadLabel: slotNode.textContent,
            };
        });
        expect(layout).toMatchObject({ flex: 'flex', column: 'column', wrap: 'wrap', separate: true, textInside: true, sceneWraps: true, rowsPaired: true, slotInsideDialog: true, rowInsideDialog: true, binInsideDialog: true, dialogFits: true, pictureLeft: true, deleteBeside: true, deleteLabel: 'Delete Slot 1' });
        expect(layout.slots).toContain('1');
        expect(layout.loadLabel).toContain(longTitle);
        await screenshot(page, info, `saves-hall-fresh-${size}`);
        await answer(page, phone, 'Close');
        if (record) console.log(`film ${size} at ${(Date.now() - filmed) / 1000}`);
        await page.context().close();
    });
}
