/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { ART_MANIFEST, PACK_RECEIPT_FILE, PACK_RECEIPT_SCHEMA, chapterDir } from '../src/boxes-and-kitties/art/packs.js';
import { campaignAssetUrl, saveCampaignAsset } from '../src/boxes-and-kitties/art/store.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignsDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, chooseBest, findEncounter, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { playToLastCard } from './boxes-and-kitties-kamige-tellings.js';

// The pictures of the bundled stories on the page: the place behind the scene, a special moment and
// its whole picture, the start of a fight, the ending, the Chronicle and the Album.
// NECONYAN_BK_STORY_ART names a folder with the real drawings for screenshots; without it every
// file is a plain picture of the size the pack promises.

const { 'twelve-for-supper': SUPPER } = bundledKamige().entries;
const OWN_SPRITE = process.env.NECONYAN_BK_OWN_SPRITE || new URL('../public/img/ai4.png', import.meta.url);
const PLAIN = Buffer.from('UklGRigAAABXRUJQVlA4IBwAAABQAQCdASoQAAkADMDOJQBWACgAAP6tBFSIAAAA', 'base64');
const DRAWINGS = process.env.NECONYAN_BK_STORY_ART || '';
const VIEWER = `${ROOT} dialog.bk-picture-view`;
const UPRIGHT = /variant=phone-portrait/;

function drawings() {
    const found = new Map();
    if (!DRAWINGS) return found;
    for (const name of fs.readdirSync(DRAWINGS, { recursive: true })) found.set(path.basename(name), path.join(DRAWINGS, name));
    return found;
}

function install(dataRoot, id) {
    const chapter = ART_MANIFEST.chapters.find(entry => entry.id === id);
    const real = drawings();
    const dir = chapterDir(id, dataRoot);
    fs.mkdirSync(dir, { recursive: true });
    for (const { file, bytes } of chapter.files) {
        const picture = real.has(file) ? fs.readFileSync(real.get(file)) : PLAIN;
        fs.writeFileSync(path.join(dir, file), Buffer.concat([picture, Buffer.alloc(Math.max(0, bytes - picture.length))]));
    }
    fs.writeFileSync(path.join(dir, PACK_RECEIPT_FILE), JSON.stringify({
        schema: PACK_RECEIPT_SCHEMA, chapter: id, version: ART_MANIFEST.artVersion, installedAt: '2026-12-27T00:00:00.000Z',
    }));
}

async function startCrown(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    const pick = page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-scenario-id='crown-of-thistles'] .bk-scn-pick`);
    await pick.scrollIntoViewIfNeeded();
    await press(page, pick, phone);
    await expect(pick).toHaveAttribute('aria-checked', 'true');
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Kris');
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    await press(page, page.locator(`${ROOT} .bk-begin`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
}

async function reopen(page, phone) {
    await page.evaluate(async () => { await window.NeconyanShell.activateMode('roleplay'); });
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
}

/** The disposable server has no model, so its notice is not part of a normal game. */
function hideNotice(page) {
    return page.evaluate(() => {
        let node = [...document.querySelectorAll('#bk-root button')].find(button => button.textContent.trim() === 'Storyteller model');
        while (node && !node.textContent.includes('house template')) node = node.parentElement;
        if (node && !node.querySelector('.bk-stage')) node.style.display = 'none';
    });
}

/** The whole drawing is on the screen, nothing cut off, and the way out is big enough for a thumb. */
async function expectWholePicture(page, caption, close) {
    const viewer = page.locator(VIEWER);
    await expect(viewer).toBeVisible({ timeout: 15000 });
    await expect(viewer.locator('.bk-picture-bar > span')).toHaveText(caption);
    await expect(viewer.locator('.bk-picture-bar button')).toHaveText(close);
    await expect(viewer.locator('img')).toHaveJSProperty('complete', true);
    await settleCssTransitions(page);
    const boxes = await viewer.evaluate(node => {
        const box = part => (({ left, top, right, bottom, height }) => ({ left, top, right, bottom, height }))(part.getBoundingClientRect());
        return { picture: box(node.querySelector('img')), bar: box(node.querySelector('.bk-picture-bar')), button: box(node.querySelector('button')), fit: window.getComputedStyle(node.querySelector('img')).objectFit, wide: window.innerWidth, tall: window.innerHeight };
    });
    expect(boxes.fit).toBe('contain');
    expect(boxes.button.height).toBeGreaterThanOrEqual(44);
    expect(Math.min(boxes.picture.left, boxes.picture.top)).toBeGreaterThanOrEqual(-1);
    expect(boxes.picture.right).toBeLessThanOrEqual(boxes.wide + 1);
    expect(boxes.picture.bottom).toBeLessThanOrEqual(boxes.bar.top + 1);
    expect(boxes.bar.bottom).toBeLessThanOrEqual(boxes.tall + 1);
    return viewer;
}

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';
    const show = async (page, info, name) => {
        await hideNotice(page);
        await settleCssTransitions(page);
        await screenshot(page, info, `story-${name}-${size}`);
    };
    const address = async locator => new URL(await locator.getAttribute('src'), 'http://game').href;

    test(`a campaign shows its places, a moment, its ending and its Chronicle on ${size}`, async ({ app }, info) => {
        test.setTimeout(270000);
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await startCrown(page, phone);
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const [id] = fs.readdirSync(campaignsDir(root)).filter(name => !name.startsWith('.'));
        let { state, campaign } = loadCampaign(root, id);
        const turn = state.turn;
        commitEvents(root, id, state, [
            { type: 'scene.updated', turn, data: { scene: { location: 'saint-ailsa-s-waystation', title: 'Saint Ailsa\'s Waystation' } } },
            { type: 'choice.locked', turn, data: { turn, set: 1, choiceId: 'a' } },
            { type: 'effects.applied', turn, data: { effects: [{ type: 'flag.set', id: 'wil_harrow_trusts_you', source: 'puzzle' }], stage: 'outcome' } },
            { type: 'turn.narrated', turn, data: { turn, narration: 'Wil Harrow looks at the jerky, then at you, and holds out the reins.', source: 'template' } },
        ], { campaign });

        // Without the download the game looks as it always did.
        await reopen(page, phone);
        const stage = page.locator(`${ROOT} .bk-stage`);
        await expect(stage).toBeVisible({ timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-moment`)).toHaveCount(0);
        await show(page, info, 'scene-before');

        install(app.dataRoot, 'story-crown-of-thistles');
        await reopen(page, phone);
        const art = page.locator(`${ROOT} .bk-stage[data-bk-moment='on'] .bk-moment-art`);
        await expect(art).toBeVisible({ timeout: 30000 });
        expect(await address(art)).toContain(`/campaigns/${id}/story/cg-4fff0ca35e`);
        expect(UPRIGHT.test(await address(art)), 'the drawing follows the shape of the stage').toBe(phone);
        expect(await layoutProblems(page)).toEqual([]);
        await show(page, info, 'moment');

        const caption = stage.locator('.bk-moment-caption');
        const controls = await caption.evaluate(node => {
            const bar = node.getBoundingClientRect();
            const art = node.parentElement.querySelector('.bk-moment-art').getBoundingClientRect();
            const buttons = [...node.querySelectorAll('button')].map(button => {
                const box = button.getBoundingClientRect();
                return box.height >= 44 && box.left >= bar.left && box.right <= bar.right
                    && button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
            });
            return { separated: art.top >= bar.bottom, buttons };
        });
        expect(controls).toEqual({ separated: true, buttons: [true, true] });
        const whole = page.locator(`${ROOT} .bk-moment-whole`);
        await press(page, whole, phone);
        const viewer = await expectWholePicture(page, 'The reins', 'Close');
        await show(page, info, 'whole-picture');
        await page.keyboard.press('Escape');
        await expect(viewer).toHaveCount(0);
        await expect(whole).toBeFocused();
        await press(page, whole, phone);
        await press(page, page.locator(`${VIEWER} button`), phone);
        await expect(viewer).toHaveCount(0);

        await press(page, page.locator(`${ROOT} .bk-moment-back`), phone);
        await expect(stage).not.toHaveAttribute('data-bk-moment', 'on');
        const place = page.locator(`${ROOT} img.bk-stage-bg`);
        expect(await address(place)).toContain('/art/asset/cb-33245573dd');
        expect(UPRIGHT.test(await address(place))).toBe(phone);
        await show(page, info, 'scene-after');

        // The Workshop keeps the moments of a game that is still being played.
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        await press(page, page.locator(`${ROOT} .bk-workshop .bk-as-tab[data-bk-tab="backgrounds"]`), phone);
        const seen = page.locator(`${ROOT} .bk-workshop .bk-picture-open`);
        await expect(seen).toHaveCount(1, { timeout: 30000 });
        await seen.scrollIntoViewIfNeeded();
        await expect(seen.locator('img')).toHaveJSProperty('complete', true);
        expect((await seen.boundingBox()).height, 'a tile, not a full page').toBeLessThan(400);
        expect(await layoutProblems(page)).toEqual([]);
        await show(page, info, 'workshop');
        await reopen(page, phone);
        await expect(stage).toBeVisible({ timeout: 30000 });

        // Turning the stage changes the drawing, and the moment that was put away stays away.
        await page.setViewportSize(phone ? { width: 852, height: 393 } : { width: 1280, height: 900 });
        await expect.poll(async () => {
            const box = await stage.boundingBox();
            return UPRIGHT.test(await address(place)) === box.height > box.width;
        }).toBe(true);
        await page.setViewportSize(phone ? { width: 393, height: 852 } : { width: 1280, height: 900 });
        await reopen(page, phone);
        await expect(stage).toBeVisible({ timeout: 30000 });
        await expect(place).toBeVisible();
        await expect(stage).not.toHaveAttribute('data-bk-moment', 'on');

        ({ state, campaign } = loadCampaign(root, id));
        const slot = 'npc:wil-harrow';
        const item = saveCampaignAsset(root, id, { bytes: fs.readFileSync(OWN_SPRITE), label: 'My own Wil', kind: 'sprite', source: 'upload', slot });
        const asset = { assetId: item.id, url: campaignAssetUrl(id, item.id), kind: 'sprite', source: 'upload', label: 'My own Wil' };
        commitEvents(root, id, state, [{ type: 'asset.assigned', turn: state.turn, data: { slot, asset } }, { type: 'ending.triggered', turn: state.turn, data: {
            class: 'triumph', id: 'end-triumph', title: 'The Crown Blooms', cause: 'Ended the story', turn: state.turn, at: '2026-12-27T00:00:00.000Z',
        } }], { campaign });
        await reopen(page, phone);
        const ending = page.locator(`${ROOT} .bk-ending`);
        await expect(ending).toBeVisible({ timeout: 60000 });
        await expect(ending.locator('.bk-ending-art')).toHaveJSProperty('complete', true);
        expect(await address(ending.locator('.bk-ending-art'))).toContain('/story/cg-e57d6bd1f0');
        expect(await layoutProblems(page)).toEqual([]);
        await show(page, info, 'ending');
        await press(page, ending.locator('.bk-ending-whole'), phone);
        await expectWholePicture(page, 'The Crown Blooms', 'Close');
        await show(page, info, 'ending-whole');
        await page.keyboard.press('Escape');

        await press(page, ending.locator('.bk-open-chronicle'), phone);
        const kept = page.locator(`${ROOT} .bk-chronicle-artwork .bk-picture-open`);
        await expect(kept).toHaveCount(3, { timeout: 30000 });
        await page.locator(`${ROOT} .bk-chronicle .bk-book-jump`).selectOption({ label: 'Campaign artwork' });
        await kept.last().scrollIntoViewIfNeeded();
        await expect(kept.last().locator('img')).toHaveJSProperty('complete', true);
        const shapes = await kept.evaluateAll(tiles => tiles.map(tile => {
            const { width, height } = tile.querySelector('img').getBoundingClientRect();
            const card = tile.closest('figure').getBoundingClientRect();
            const words = tile.closest('figure').querySelector('figcaption').getBoundingClientRect();
            return { shape: (width / height).toFixed(2), above: Math.round(words.top - tile.getBoundingClientRect().bottom), below: Math.round(card.bottom - words.bottom) };
        }));
        expect(shapes.map(({ shape }) => shape), 'an own picture stays square, a story picture has no empty bands').toEqual(['1.00', '1.78', '1.78']);
        for (const { above, below } of shapes) expect(Math.max(above, below), 'nothing empty inside a card').toBeLessThan(16);
        expect(await layoutProblems(page)).toEqual([]);
        await show(page, info, 'chronicle');
        await kept.first().scrollIntoViewIfNeeded();
        await show(page, info, 'chronicle-own');
        await press(page, kept.nth(1), phone);
        await expectWholePicture(page, 'The reins', 'Close');
        // A tap anywhere puts the picture away.
        await page.locator(`${VIEWER} img`).click();
        await expect(page.locator(VIEWER)).toHaveCount(0);
    });

    test(`a fight opens with its picture once on ${size}`, async ({ app }, info) => {
        test.setTimeout(270000);
        install(app.dataRoot, 'story-crown-of-thistles');
        const { page } = await openAccount(app, { phone, contextOptions: { reducedMotion: 'reduce' } });
        await openMode(page);
        await startCrown(page, phone);
        expect(await findEncounter(page, phone)).toBe(true);
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), phone);
        const viewer = await expectWholePicture(page, 'The troll on the moor', 'Carry on');
        expect(await viewer.evaluate(node => window.getComputedStyle(node).animationName)).toBe('none');
        await show(page, info, 'fight');
        await press(page, viewer.locator('button'), phone);
        await expect(viewer).toHaveCount(0);
        await show(page, info, 'fight-after');
        await reopen(page, phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-battle`).first()).toBeVisible({ timeout: 30000 });
        await settle(page);
        await expect(page.locator(VIEWER)).toHaveCount(0);
    });

    test(`a fight's picture stays closed when a move is already on its way on ${size}`, async ({ app }) => {
        test.setTimeout(270000);
        install(app.dataRoot, 'story-crown-of-thistles');
        const { page } = await openAccount(app, { phone, contextOptions: { reducedMotion: 'reduce', serviceWorkers: 'block' } });
        await openMode(page);
        await startCrown(page, phone);
        expect(await findEncounter(page, phone)).toBe(true);
        const hold = async address => {
            let release;
            const open = new Promise(resolve => { release = resolve; });
            let asked = false;
            await page.route(address, async route => {
                asked = true;
                await open;
                await route.continue();
            });
            const waiting = () => expect.poll(() => asked, { timeout: 30000, message: `asked for ${address}` }).toBe(true);
            return { release, waiting };
        };
        // The part that draws the picture arrives late, after the player's first move.
        const picture = await hold('**/components/moment.js*');
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), phone);
        await expect(page.locator(`${ROOT} .bk-battle`).first()).toBeVisible({ timeout: 30000 });
        await picture.waiting();
        const reply = await hold('**/choose');
        await chooseBest(page, phone);
        await reply.waiting();
        const loaded = page.waitForResponse(response => response.url().includes('/components/picture-view.js'));
        picture.release();
        await loaded;
        await settle(page);
        await expect(page.locator(VIEWER)).toHaveCount(0);
        reply.release();
        await waitForChoices(page);
        await expect(page.locator(VIEWER)).toHaveCount(0);
    });

    test(`a kamige shows its pictures and its people, and keeps the pictures in the Album on ${size}`, async ({ app }, info) => {
        test.setTimeout(270000);
        for (const id of ['story-twelve-for-supper', 'covers-stories']) install(app.dataRoot, id);
        const { page } = await openAccount(app, { phone });
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        await openKamige(page);
        await beginStory(page, SUPPER.scenario.title, phone);
        await settled(page);
        await closeStageCard(page, phone);
        await expect(page.locator(`${ROOT} .bk-moment`)).toBeVisible({ timeout: 30000 });
        await show(page, info, 'kamige-moment');
        await press(page, page.locator(`${ROOT} .bk-moment-back`), phone);
        const person = page.locator(`${ROOT} .bk-stage-actors img[src*="sc-twelve-for-supper-"]`).first();
        // The stage shows whoever speaks on the open page, so turn to a villager's first line.
        const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
        for (let turned = 0; turned < 12 && !(await person.isVisible()) && await next.isEnabled(); turned++) {
            await press(page, next, phone);
            await settle(page);
        }
        await expect(person).toBeVisible();
        await expect(person).toHaveJSProperty('complete', true);
        const place = page.locator(`${ROOT} img.bk-stage-bg`);
        expect(await address(place)).toContain('/art/asset/cb-');
        expect(await layoutProblems(page)).toEqual([]);
        await show(page, info, 'kamige');

        const [id] = fs.readdirSync(campaignsDir(root)).filter(name => !name.startsWith('.'));
        const last = playToLastCard(root, id, SUPPER, 'a-place-laid-for-you');
        await page.goto(new URL(`/?neconyanView=kamige-maker&campaign=${id}`, page.url()).href);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await settled(page);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        await press(page, page.locator(`${ROOT} .bk-page--choices .bk-plaque`).filter({ hasText: last.text }).first(), phone);
        const ending = page.locator(`${ROOT} .bk-ending`);
        await expect(ending).toBeVisible({ timeout: 60000 });
        expect(await address(ending.locator('.bk-ending-art'))).toContain('/story/cg-6552b8be09');
        await show(page, info, 'kamige-ending');

        const album = async () => {
            await page.goto(new URL('/?neconyanView=kamige-maker', page.url()).href);
            await press(page, page.locator(`${ROOT} .bk-album-open`), phone);
            await expect(page.locator(`${ROOT} .bk-album-kamige[data-kamige-id="twelve-for-supper"]`)).toBeVisible({ timeout: 60000 });
        };
        await album();
        const kept = page.locator(`${ROOT} .bk-album-moments .bk-picture-open`);
        await expect(kept.first()).toBeVisible();
        await kept.first().scrollIntoViewIfNeeded();
        await expect(kept.first().locator('img')).toHaveJSProperty('complete', true);
        expect(await layoutProblems(page)).toEqual([]);
        await show(page, info, 'album');
        const caption = await kept.first().locator('img').getAttribute('alt');
        await press(page, kept.first(), phone);
        await expect(page.locator(`${VIEWER} .bk-picture-bar > span`)).toHaveText(caption);
        await show(page, info, 'album-whole');
        await page.keyboard.press('Escape');

        fs.rmSync(chapterDir('story-twelve-for-supper', app.dataRoot), { recursive: true });
        await album();
        const story = page.locator(`${ROOT} .bk-album-kamige[data-kamige-id="twelve-for-supper"]`);
        const notice = story.locator('.bk-album-download');
        await expect(notice).toHaveText('This story\'s pictures are an optional download. To get them, go back to the Hall, open the Workshop, then Packs, and look under Story pictures.');
        await notice.scrollIntoViewIfNeeded();
        await expect(story).not.toContainText('gone missing');
        await expect(kept).toHaveCount(0);
        expect(await layoutProblems(page)).toEqual([]);
        await show(page, info, 'album-missing');
        // The way it names is there: every word in it is on the screen it leads to.
        await press(page, page.getByRole('button', { name: 'Back to the Hall' }), phone);
        await press(page, page.locator(`${ROOT} .bk-hall`).getByRole('button', { name: 'Workshop' }), phone);
        await press(page, page.locator(`${ROOT} .bk-workshop`).getByRole('tab', { name: 'Packs' }), phone);
        await expect(page.locator(`${ROOT} .bk-workshop`).getByRole('heading', { name: 'Story pictures' })).toBeVisible({ timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-art-card[data-bk-art-chapter='story-twelve-for-supper'] .bk-art-download`)).toBeAttached();
    });
}
