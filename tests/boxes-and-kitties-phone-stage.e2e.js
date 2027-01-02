/* global createImageBitmap, document, getComputedStyle, OffscreenCanvas, requestAnimationFrame, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { PNG } from 'pngjs';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { invitedPerson } from '../src/boxes-and-kitties/builder/kamige-cast.js';
import { write as writeCard } from '../src/character-card-parser.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { LIVE_SETTINGS, PART_VALUES, openBuild, openTab } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, STAGE_BASELINE, beginCampaign, goToChoice, goToChoicesPage, goToSetupStep, openAccount, openMode, openSetupExtra, openStudioTab, openWebKitAccount, press, screenshot, settle, showStudioPreview, useOriginalStage } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, follow, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { applyIOSOnlyCss } from './ios-safari-emulation.js';

// Who stands on the stage while a story is read, and whether every word of it can be read: with invited characters and a Persona who have sprites.

const PERSONA = 'kris-persona.png';
const STORY = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8')));
const REST = {
    puzzles: ['The Shut Pantry', 'The Stopped Clock'].map(title => ({ title, goal: 'Find out why it was shut before supper.', holder: null, skill: 'Read the marks on the door with care.', costly: 'Force the lock and spoil what is inside.' })),
    opening: { direction: 'Start at the locked dining hall door as rain lashes the panes.', pinned: null },
    ally: { ...PART_VALUES.ally, name: 'Ada Vane', role: 'Housekeeper', about: 'Knows every latch, cellar door and back stair in the hall.' },
    bible: [{ title: 'The Supper Pact', kind: 'rule', keys: ['supper', 'pact'], text: 'Nobody leaves the table before the clock strikes midnight.' }],
};
const ALHAITHAM = { key: 'alhaitham.png', name: 'Alhaitham', role: 'starter' };
const TAMSIN = { key: 'tamsin.png', name: 'Tamsin Duarte', role: 'starter' };
const OREN = { key: 'oren.png', name: 'Oren Kovacs', role: 'starter' };
const TOLD = 'The rain came down the hill in long grey ropes, and the lamp over the shop door swung until its chain sang. Nobody spoke. *The clock had stopped at ten past nine. Nobody had wound it since Rumia left, and nobody would say so.* Behind the counter the kettle ticked as it cooled; somewhere above, a board gave under a careful foot, waited, and gave again.';
const SAID = '"You ask where I was when the lamp went out, and I will tell you, though the answer is of no use to you. I was reading. I had reached the forty-first page of a notebook that nobody else in this village has opened in a decade. When a man stands in a doorway with wet boots and says he has been indoors all night, I do not need a second witness. It closes the case!!"';
const QUESTION = 'Did anyone check the back door before the lamp went out?';
const ANSWER = `*Beau swivels an ear.* "I checked it just before nine, when the cook was still humming, and it latched. The second time I tried it, the bolt turned under my paw without catching, without even making a sound.

Could somebody have come in that way? Yes; somebody could have left the same way, too. If you look beneath the third stair, not the fourth, you'll find a strip of blue cloth where a nail sticks out. That's why I didn't go after the footsteps. I wanted to see who'd come back to look for it.

Nobody came while the lamp was out. When it was lit again there was a second set of prints on the boards, smaller than the first, and they stopped at the pantry as if whoever made them had been lifted off the floor. I put a saucer over the clearest one. It's still there, unless the cook has tidied it away, and I would rather you looked at it before anybody else does." (・_・;)`;
const ACTIVE = `${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`;
const LAYOUTS = ['classic-adv', 'storybook-folio', 'cinema-dock', 'casebook-column', 'phantom-stage', 'standing-stage', 'pantheon-plaque', 'nvl-overlay', 'tactical-minimal'];

async function checkSidewaysHall(page, names) {
    const hall = page.getByRole('region', { name: 'Hall', exact: true });
    for (const zoom of ['125%', '100%']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await expect.poll(() => hall.evaluate(region => {
            const root = region.closest('#bk-root');
            return root.scrollWidth <= root.clientWidth + 1 && root.scrollLeft === 0;
        })).toBe(true);
        if (zoom === '100%') {
            const sameLayout = await hall.evaluate(region => {
                const header = region.querySelector('.bk-hall-head');
                const geometry = () => Array.from(header.querySelectorAll('.bk-hall-mark, .bk-hall-titles, .bk-hall-actions, button'), node => {
                    const { x, y, width, height } = node.getBoundingClientRect();
                    return [x, y, width, height];
                });
                const current = geometry();
                // Turn off this Hall's container query to measure the existing three-column header.
                region.style.containerType = 'normal';
                const previous = geometry();
                region.style.removeProperty('container-type');
                return JSON.stringify(current) === JSON.stringify(previous);
            });
            expect(sameLayout).toBe(true);
        }
        for (const name of names) {
            const control = hall.getByRole('button', { name, exact: true });
            await control.scrollIntoViewIfNeeded();
            await expect(control).toBeInViewport({ ratio: 0.99 });
            await expect.poll(() => control.evaluate(button => {
                const bounds = button.getBoundingClientRect();
                const viewport = button.closest('#bk-root').getBoundingClientRect();
                const label = document.createRange();
                label.selectNodeContents(button);
                const text = label.getBoundingClientRect();
                return bounds.left >= viewport.left - 1 && bounds.right <= viewport.right + 1
                    && text.left >= bounds.left - 1 && text.right <= bounds.right + 1;
            })).toBe(true);
            await control.tap({ trial: true });
        }
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
}

test('keeps the first Twelve for Supper narration visible when a large-text phone turns sideways', async ({ app }, info) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: true });
    await openKamige(page);
    await beginStory(page, 'Twelve for Supper', true);
    await closeStageCard(page, true);
    const active = page.locator(ACTIVE);
    const opening = 'The bus sets you down in Nether Wick and pulls away before you have both straps of your bag on. The driver does not look back. The road behind you is already empty.';
    const start = [
        opening,
        'In your pocket is the invitation. \'Come for the Well Supper. Come early. Please.\' The ink is smudged from left to right, where her left hand dragged across it. Rumia smudges everything she writes.',
        'There is one lit window. It is a shop, and a bell rings over the door.',
    ].join(' ');
    await expect(active).toContainText('The bus sets you down');
    await expect(pager(page, 'prev')).toBeDisabled();
    await page.setViewportSize({ width: 852, height: 393 });

    const rail = page.locator('#neconyan-workspace-rail');
    const back = page.getByRole('button', { name: 'Back to the Hall', exact: true });
    const reader = page.getByRole('group', { name: 'Reading', exact: true });
    const persona = page.locator(`${ROOT} .bk-stage-actors [data-bk-actor-id="pc"]`);
    await expect(rail).toBeHidden();
    await expect(pager(page, 'prev')).toBeDisabled();
    await expect.poll(() => page.locator(ROOT).evaluate(root => {
        const bounds = selector => root.querySelector(selector).getBoundingClientRect();
        const title = bounds('.bk-stage-plate');
        const portraits = bounds('.bk-stage-actors');
        return {
            fullWidth: root.clientWidth === window.innerWidth,
            portraitsBelow: portraits.height > 0 && title.bottom <= portraits.top + 1,
        };
    })).toEqual({ fullWidth: true, portraitsBelow: true });

    const fitOf = text => text.evaluate(line => {
        const slide = line.closest('.bk-page');
        // The pages were laid out again since the line was found.
        if (!slide?.parentElement) return null;
        const track = slide.parentElement.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(line);
        const words = range.getBoundingClientRect();
        return {
            wordsInTrack: words.height > 0 && words.top >= track.top - 1 && words.bottom <= track.bottom + 1
                && words.left >= track.left - 1 && words.right <= track.right + 1,
            scrolls: slide.scrollHeight > slide.clientHeight + 1,
            fullContent: slide.classList.contains('bk-page--full-content'),
        };
    });
    const textFits = text => expect.poll(() => fitOf(text)).toEqual({ wordsInTrack: true, scrolls: false, fullContent: false });

    for (const zoom of ['100%', '125%']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await settle(page);
        await expect(active.locator('.bk-bubble-text')).toContainText('The bus sets you down');
        const geometry = await page.locator(`${ROOT} .bk-table-view`).evaluate(table => {
            const selectors = ['.bk-scroll', '.bk-folio', '.bk-left', '.bk-manuscript', '.bk-story-pager', '.bk-pages', '.bk-pager-bar', '.bk-reader', '.bk-tabs', '.bk-page[data-bk-active="true"]'];
            const boxes = [table, ...selectors.map(selector => table.querySelector(selector))];
            const line = table.querySelector('.bk-page[data-bk-active="true"] .bk-bubble-text');
            const words = document.createRange();
            words.selectNodeContents(line);
            return { boxes: boxes.map(node => node.getBoundingClientRect().toJSON()), words: words.getBoundingClientRect().toJSON() };
        });
        await info.attach(`sideways-geometry-${zoom}`, { contentType: 'application/json', body: JSON.stringify({ ...geometry, fit: await fitOf(active.locator('.bk-bubble-text')) }) });
        await textFits(active.locator('.bk-bubble-text'));
        await expect(persona).toBeInViewport({ ratio: 0.5 });
        await expect(pager(page, 'prev')).toBeInViewport({ ratio: 0.99 });
        for (const control of [back, pager(page, 'next'), ...[/^Read the story so far$/, /^Auto$/, /^Speed:/].map(name => reader.getByRole('button', { name }))]) {
            await expect(control).toBeInViewport({ ratio: 0.99 });
            await control.tap({ trial: true });
        }
    }

    // Every word up to the first speaker is read with Next, on pages that neither cut nor scroll.
    const readOpening = async name => {
        await turnTo(page, true, 'The bus sets you down');
        await expect(pager(page, 'prev')).toBeDisabled();
        let read = '';
        for (let part = 0; part < 30 && read.length < start.length; part++) {
            const text = active.locator('.bk-bubble-text');
            await textFits(text);
            if (!part) await screenshot(page, info, name);
            read = `${read} ${(await text.innerText()).trim()}`.trim();
            if (read.length < start.length) await press(page, pager(page, 'next'), true);
        }
        expect(read, name).toBe(start);
    };
    await readOpening('twelve-for-supper-sideways-large-page1');
    for (const zoom of ['100%', '125%']) {
        await page.setViewportSize({ width: 393, height: 852 });
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await settle(page);
        await turnTo(page, true, 'The bus sets you down');
        await page.setViewportSize({ width: 852, height: 393 });
        await settle(page);
        await readOpening(`twelve-for-supper-turned-${parseInt(zoom)}`);
    }
    for (const zoom of ['100%', '125%']) {
        await comeBack(page, true, () => page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom));
        await readOpening(`twelve-for-supper-opened-sideways-${parseInt(zoom)}`);
    }

    // A card that cannot be split scrolls inside its page, and the page buttons stay on the screen.
    const tallCard = await page.addStyleTag({ content: '#bk-root .bk-story-pager .bk-bubble { min-height: 400px !important; }' });
    await page.evaluate(() => { document.documentElement.style.fontSize = '100%'; });
    await expect(active).toHaveClass(/bk-page--full-content/);
    await settle(page);
    const reach = await active.evaluate(slide => {
        const scroller = slide.closest('.bk-scroll');
        slide.scrollTop = slide.scrollHeight;
        const [card, track, view, next] = [slide.querySelector('.bk-bubble'), slide.parentElement, scroller, slide.closest('.bk-story-pager').querySelector('.bk-pager-next')]
            .map(node => node.getBoundingClientRect());
        const result = { tall: card.height >= 399, end: card.bottom <= track.bottom + 1, next: next.top >= track.bottom - 1 && next.bottom <= view.bottom + 1, scrolled: slide.scrollTop > 0, still: scroller.scrollTop === 0 };
        slide.scrollTop = 0;
        return result;
    });
    expect(reach).toEqual({ tall: true, end: true, next: true, scrolled: true, still: true });
    await tallCard.evaluate(style => style.remove());
    await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
    await expect(active).not.toHaveClass(/bk-page--full-content/);
    await turnTo(page, true, 'Oh! You came on the bus.');
    for (const zoom of ['100%', '125%']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        await expect(active.locator('.bk-bubble-name')).toHaveText('Bryony Sallow');
        await textFits(active.locator('.bk-bubble-name'));
        await textFits(active.locator('.bk-bubble-text'));
    }
    await back.tap();
    const hall = page.getByRole('region', { name: 'Hall', exact: true });
    await expect(hall).toBeVisible();
    await expect(rail).toBeVisible();
    await screenshot(page, info, 'twelve-for-supper-sideways-large-hall');
    await checkSidewaysHall(page, ['New kamige', 'Make a kamige', 'Album', 'Workshop', 'Table Studio', 'Close']);
    await hall.getByRole('button', { name: 'New kamige', exact: true }).tap();
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await expect(rail).toBeVisible();
});

test('a short sideways Boxes & Kitties table gives the sidebar back to the Hall and Setup', async ({ app }) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);
    await beginCampaign(page, { phone: true });
    await page.setViewportSize({ width: 852, height: 393 });

    const rail = page.locator('#neconyan-workspace-rail');
    const back = page.getByRole('button', { name: 'Back to the Hall', exact: true });
    await expect(rail).toBeHidden();
    for (const size of ['100%', '125%']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
        await expect(back).toBeInViewport({ ratio: 0.99 });
        await back.tap({ trial: true });
    }
    await back.tap();
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
    await expect(rail).toBeVisible();
    await checkSidewaysHall(page, ['New game', 'Workshop', 'Table Studio', 'Close']);
    await page.locator(`${ROOT} .bk-new-game`).tap();
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await expect(rail).toBeVisible();
});

function storyParts([lead, other]) {
    const parts = structuredClone(Object.fromEntries(Object.entries(STORY.parts).map(([part, { value }]) => [part, value])));
    const speaker = invitedPerson(lead).id;
    parts.scenes.scenes[0].present.push(speaker);
    parts.script.scenes['the-bus-does-not-wait'].lines.splice(3, 0,
        { tag: 'narrate', text: TOLD },
        { tag: 'say', speaker, expression: 'neutral', text: SAID },
        { tag: 'say', speaker: 'kit-arkwright', expression: 'neutral', text: '*Kit folds his arms.* "He was asleep on it."' },
        { tag: 'say', speaker, expression: 'neutral', text: 'Both can be true.' });
    if (other) parts.scenes.scenes[1].present.push(invitedPerson(other).id);
    return { ...parts, ...REST };
}

const send = (page, method, url, body) => page.evaluate(async args => (await import('/scripts/boxes-and-kitties/api.js')).createApi().call(...args), [method, url, body]);

/** A character card with a real picture, 200 x 300 in one colour. */
function card(name, colour) {
    const png = new PNG({ width: 200, height: 300 });
    for (let i = 0; i < png.data.length; i += 4) png.data.set([...colour, 255], i);
    return writeCard(PNG.sync.write(png), JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name} keeps a notebook.`, personality: 'Dry.', first_mes: '', mes_example: '', scenario: '' } }));
}

const figure = (page, colour) => page.evaluate(colour => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 900;
    const draw = canvas.getContext('2d');
    draw.fillStyle = colour;
    draw.fillRect(110, 230, 180, 660);
    draw.arc(200, 140, 85, 0, 7);
    draw.fill();
    return canvas.toDataURL('image/png');
}, colour);

/** Plays 'Wrong Turn', a finished story with Alhaitham brought along, as Kris. Everyone but the villagers has a sprite. */
async function begin(app, phone, { openPage = openAccount, afterReload, cast = [ALHAITHAM], persona = 'Kris', artwork = {} } = {}) {
    const folder = path.join(app.dataRoot, 'default-user');
    fs.mkdirSync(path.join(folder, 'User Avatars'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'User Avatars', PERSONA), makeCharacterPng({ name: persona }));
    const { page } = await openPage(app, { phone, configureSettings: ({ power_user: saved }) => {
        saved.personas = { ...saved.personas, [PERSONA]: persona };
        saved.persona_descriptions = { ...saved.persona_descriptions, [PERSONA]: { description: `${persona} is a detective.`, title: '', position: 0 } };
    } });
    for (const { key, name } of cast) fs.writeFileSync(path.join(folder, 'characters', key), card(name, [150, 60, 190]));
    const { build } = await send(page, 'POST', '/builds', { kind: 'kamige', title: 'Wrong Turn' });
    const selection = await send(page, 'POST', '/cast-selections', {});
    const picked = await send(page, 'PUT', `/cast-selections/${selection.id}`, { op: 'add', items: cast.map(({ key, role }) => ({ key, role })) });
    const kamige = { ...build.brief.kamige, ...STORY.brief.kamige };
    const set = await send(page, 'PUT', `/builds/${build.id}`, { revision: build.revision, brief: { ...build.brief, kamige }, setup: { ...build.setup, castSelection: { id: picked.id, revision: picked.revision, manifestHash: picked.manifestHash } } });
    const parts = storyParts(cast);
    await send(page, 'PUT', `/builds/${build.id}`, { revision: set.build.revision, parts: Object.fromEntries(Object.entries(parts).map(([part, value]) => [part, { value }])) });

    await openKamige(page);
    await openBuild(page, 'Wrong Turn', phone);
    await openTab(page, 'brief', phone);
    await press(page, page.locator(`${ROOT} .bk-bld .bk-bld-primary`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 60000 });
    await goToSetupStep(page, 'character', phone);
    await press(page, page.locator(`${ROOT} .bk-persona-option[data-bk-persona='${PERSONA}']`), phone);
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    const asked = page.waitForRequest(request => /boxes-and-kitties\/campaigns\/[a-z2-7]{20}/.test(request.url()));
    await press(page, page.locator(`${ROOT} .bk-begin`), phone);
    const id = (await asked).url().match(/campaigns\/([a-z2-7]{20})/)[1];
    await settled(page);

    const { state } = await send(page, 'GET', `/campaigns/${id}`);
    const speaker = cast[0].name;
    const member = [...state.party.active, ...state.party.reserve].find(person => person.name === speaker).id;
    const sprites = {};
    for (const [who, slot, colour, portrait] of [[persona, 'pc:neutral', '#207040', artwork.persona], ['Beau', 'gm:neutral', '#d08020', artwork.gm], [speaker, `party:${member}`, '#106080', artwork.speaker], [speaker, `party:${member}:thinking`, '#1070a0']]) {
        const mime = portrait ? 'image/webp' : 'image/png';
        const data = portrait ? `data:${mime};base64,${fs.readFileSync(new URL(portrait, import.meta.url)).toString('base64')}` : await figure(page, colour);
        const made = await send(page, 'POST', `/campaigns/${id}/assets/upload`, { kind: 'sprite', slot, label: slot, mime, data, cutout: false });
        (sprites[who] ??= []).push(JSON.stringify(made).match(/upl-[a-z0-9-]+/)[0]);
    }
    await comeBack(page, phone, afterReload);
    return { page, id, sprites };
}

/** Reloads the app and opens the story again from the Hall. */
async function comeBack(page, phone, afterReload) {
    await page.reload();
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await openKamige(page);
    await afterReload?.(page);
    await press(page, page.getByRole('button', { name: /^Continue / }).first(), phone);
    await settled(page);
    await closeStageCard(page, phone);
    await settle(page);
}

/** An ordinary story on its first choices page, with the given drawings uploaded for the GM and the Persona. */
async function ordinaryStory(app, phone, drawings) {
    const { page } = await openAccount(app, { phone });
    await openMode(page);
    await beginCampaign(page, { phone, name: 'Wren Ashdown', gm: 'beau' });
    const id = await page.evaluate(async () => (await (await import('/scripts/boxes-and-kitties/api.js')).createApi().overview()).active[0].id);
    const made = {};
    for (const [who, drawing] of Object.entries(drawings)) {
        const data = `data:image/webp;base64,${fs.readFileSync(new URL(DRAWINGS[drawing], import.meta.url)).toString('base64')}`;
        made[who] = JSON.stringify(await send(page, 'POST', `/campaigns/${id}/assets/upload`, { kind: 'sprite', slot: `${who}:neutral`, label: `${who}:neutral`, mime: 'image/webp', data, cutout: false })).match(/upl-[a-z0-9-]+/)[0];
    }
    await page.reload();
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
    await openMode(page);
    await press(page, page.getByRole('button', { name: /^Continue / }).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await goToChoicesPage(page, phone);
    await expect(slot(page, 'primary')).toHaveAttribute('src', new RegExp(made.gm));
    if (made.pc) await expect(slot(page, 'secondary')).toHaveAttribute('src', new RegExp(made.pc));
    return page;
}

const slot = (page, which) => page.locator(`${ROOT} .bk-actor-${which} img`);
const crest = page => page.locator(`${ROOT} .bk-stage-crest`);
const pager = (page, way) => page.locator(`${ROOT} .bk-story-pager .bk-pager-${way}`);

/** The page on screen: who speaks, every word of it, and how far it runs past its box. */
const open = page => page.evaluate(() => {
    const node = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
    const bubble = node.querySelector('.bk-aside-box .bk-bubble, .bk-page-inner > .bk-bubble, .bk-talk-line .bk-bubble');
    const box = node.querySelector('.bk-aside-box');
    const buttonCentres = [...document.querySelectorAll('#bk-root .bk-story-pager .bk-pager-bar button')]
        .filter(button => button.getClientRects().length)
        .map(button => {
            const { top, height } = button.getBoundingClientRect();
            return top + height / 2;
        });
    return {
        kind: node.dataset.bkPageKind,
        tag: bubble?.dataset.bkTag,
        speakerKey: bubble?.dataset.bkSpeakerKey,
        tone: bubble?.dataset.bkLineTone,
        part: bubble?.querySelector('.bk-bubble-part')?.textContent,
        who: bubble?.querySelector('.bk-bubble-head')?.textContent ?? '',
        hasPortrait: Boolean(bubble?.querySelector('.bk-bubble-media')),
        text: bubble?.querySelector('.bk-bubble-text')?.textContent ?? '',
        over: Math.max(node.scrollHeight - node.clientHeight, box ? box.scrollHeight - box.clientHeight : 0),
        cut: Math.max(0, node.getBoundingClientRect().bottom - node.parentElement.getBoundingClientRect().bottom,
            bubble ? bubble.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom : 0),
        oneRow: Math.max(...buttonCentres) - Math.min(...buttonCentres) < 4,
        fullContent: node.classList.contains('bk-page--full-content'),
    };
});

/** How much of the picture's place above the text changes when the picture goes: near 0 when it is hidden or lies behind something. */
async function painted(page, image) {
    const box = await image.boundingBox();
    if (!box) return 0;
    const top = Math.max(0, box.y);
    const left = Math.max(0, box.x);
    const words = await page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`).boundingBox();
    const clip = { x: left, y: top, width: Math.min(page.viewportSize().width, box.x + box.width) - left, height: Math.min(words.y, box.y + box.height) - top };
    const shot = async () => PNG.sync.read(await page.screenshot({ clip, scale: 'css', animations: 'disabled' })).data;
    const shown = await shot();
    await image.evaluate(node => { node.style.visibility = 'hidden'; });
    const gone = await shot();
    await image.evaluate(node => { node.style.visibility = ''; });
    let changed = 0;
    for (let i = 0; i < shown.length; i += 4) if (Math.abs(shown[i] - gone[i]) + Math.abs(shown[i + 1] - gone[i + 1]) + Math.abs(shown[i + 2] - gone[i + 2]) > 24) changed++;
    return changed / (shown.length / 4);
}

/** The person whose name is on the page stands there in his own picture, and Kris beside him. */
async function rightPeople(page, { who, kind, tag }, sprites, phone) {
    const speaker = ['Alhaitham', 'Kit', 'Bryony'].find(name => who.startsWith(name)) ?? 'Beau';
    const note = `${kind} page of ${who || 'the narrator'}`;
    const own = who => new RegExp(sprites[who].join('|'));
    if (tag === 'narrate') {
        await expect(page.locator(`${ROOT} .bk-stage-cast > span`)).toHaveText(['Alhaitham', 'Kris', 'Bryony Sallow', 'Kit Arkwright']);
        await expect(slot(page, 'primary')).toHaveAttribute('src', own('Alhaitham'));
        await expect(page.locator(`${ROOT} .bk-actor-primary`)).toHaveAttribute('data-bk-speaking', 'false');
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-persona', 'auto');
        await expect(slot(page, 'secondary')).toHaveAttribute('src', own('Kris'));
        await expect(page.locator(`${ROOT} .bk-actor-secondary`)).toHaveAttribute('data-bk-speaking', 'false');
        await expect.poll(() => painted(page, slot(page, 'secondary')), { message: `${note}: Kris is seen during narration` }).toBeGreaterThan(0.15);
        return;
    }
    if (sprites[speaker]) {
        await expect(slot(page, 'primary'), note).toHaveAttribute('src', own(speaker));
        await expect.poll(() => painted(page, slot(page, 'primary')), { message: `${note}: the speaker is seen` }).toBeGreaterThan(0.15);
        await expect(crest(page), note).toBeHidden();
    } else {
        await expect(crest(page), note).toBeVisible();
        await expect(crest(page), note).toContainText(speaker);
        await expect(slot(page, 'primary'), note).toBeHidden();
    }
    if (sprites[speaker] || phone) {
        await expect(slot(page, 'secondary'), note).toHaveAttribute('src', own('Kris'));
        await expect.poll(() => painted(page, slot(page, 'secondary')), { message: `${note}: Kris is seen` }).toBeGreaterThan(0.15);
    }
}

/** The names beside the title: whole, readable, off every face, and no figure stands or measures differently for them. */
/** The share of each name on stage that a figure hides. */
async function coveredNames(page) {
    const names = await page.locator(`${ROOT} .bk-stage-cast > span`).evaluateAll(labels => labels.map(label => {
        const words = document.createRange();
        words.selectNodeContents(label);
        const { left, top, right, bottom } = words.getBoundingClientRect();
        return { text: label.textContent, left, top, right, bottom };
    }));
    const left = Math.max(0, Math.min(...names.map(name => name.left)));
    const top = Math.min(...names.map(name => name.top));
    const clip = { x: left, y: top, width: Math.max(...names.map(name => name.right)) - left, height: Math.max(...names.map(name => name.bottom)) - top };
    const shot = async () => PNG.sync.read(await page.screenshot({ clip, scale: 'css', animations: 'disabled' }));
    const figures = page.locator(`${ROOT} .bk-stage-actors`);
    const shown = await shot();
    await figures.evaluate(node => { node.style.visibility = 'hidden'; });
    const bare = await shot();
    await figures.evaluate(node => { node.style.visibility = ''; });
    return names.map(name => {
        let covered = 0;
        for (let y = Math.max(0, Math.floor(name.top - top)); y < Math.min(shown.height, name.bottom - top); y++) {
            for (let x = Math.max(0, Math.floor(name.left - left)); x < Math.min(shown.width, name.right - left); x++) {
                const at = (y * shown.width + x) * 4;
                if (Math.abs(shown.data[at] - bare.data[at]) + Math.abs(shown.data[at + 1] - bare.data[at + 1]) + Math.abs(shown.data[at + 2] - bare.data[at + 2]) > 24) covered++;
            }
        }
        return [name.text, covered / ((name.right - name.left) * (name.bottom - name.top))];
    });
}

async function checkNarrationPlate(page, info) {
    const row = page.locator(`${ROOT} .bk-stage-cast`);
    const sprites = () => page.locator(`${ROOT} .bk-stage-actors .bk-actor-slot:not([hidden]) img`).evaluateAll(images => images.map(image => {
        const { x, y, width, height } = image.getBoundingClientRect();
        return { x, y, width, height };
    }));
    const steady = async () => {
        await settleCssTransitions(page);
        await settle(page);
        return sprites();
    };
    for (const [width, height, zoom] of [[393, 852, '100%'], [393, 852, '125%'], [852, 393, '100%'], [852, 393, '125%']]) {
        const where = `${width}x${height} at ${zoom}`;
        await page.setViewportSize({ width, height });
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
        const now = await steady();
        expect(now, where).toHaveLength(2);
        await expect(row.locator('span')).toHaveText(['Alhaitham', 'Kris', 'Bryony Sallow', 'Kit Arkwright']);
        const measured = await row.evaluate(cast => {
            const box = node => node.getBoundingClientRect().toJSON();
            const ink = node => {
                const range = document.createRange();
                range.selectNodeContents(node);
                return range.getBoundingClientRect().toJSON();
            };
            const table = cast.closest('.bk-table-view');
            const track = () => {
                const { top, height } = table.querySelector('.bk-story-pager .bk-pages').getBoundingClientRect();
                return { top, height };
            };
            const wrap = table.querySelector('.bk-stage-cast-wrap');
            const withNames = track();
            wrap.hidden = true;
            const withoutNames = track();
            wrap.hidden = false;
            return {
                title: ink(table.querySelector('.bk-scene-title')), names: [...cast.children].map(ink), plate: box(wrap.parentElement),
                stage: box(cast.closest('.bk-stage')), bar: box(table.querySelector('.bk-topbar')), withNames, withoutNames,
                faces: [...table.querySelectorAll('.bk-actor-slot[data-bk-fit="head"]:not([hidden])')].map(actor => {
                    const at = actor.getBoundingClientRect();
                    const head = name => parseFloat(actor.style.getPropertyValue(`--bk-head-${name}`));
                    return { x: at.left + head('x'), top: at.top + head('y'), size: head('s') };
                }),
            };
        });
        await info.attach(`cast-plate-${width}x${height}-${zoom}`, { contentType: 'application/json', body: JSON.stringify({ ...measured, sprites: now }) });
        const { title, names, plate, stage, bar, faces } = measured;
        const inside = (words, top, bottom) => words.height > 0 && words.top >= top - 1 && words.bottom <= bottom + 1 && words.left >= stage.left - 1 && words.right <= stage.right + 1;
        expect(inside(title, Math.max(bar.bottom, stage.top), plate.bottom), `${where}: the title is whole`).toBe(true);
        for (const [i, name] of names.entries()) {
            expect(inside(name, title.bottom - 1, stage.bottom), `${where}: name ${i + 1} is whole`).toBe(true);
            for (const face of faces) {
                const apart = name.right <= face.x - face.size * 0.45 || name.left >= face.x + face.size * 0.45 || name.bottom <= face.top + 1 || name.top >= face.top + face.size;
                expect(apart, `${where}: name ${i + 1} leaves the face free`).toBe(true);
            }
        }
        expect(faces, where).toHaveLength(2);
        expect(measured.withNames, `${where}: the story keeps its room`).toEqual(measured.withoutNames);

        // The figures are drawn over the plate, so taking them away must not uncover any of the names.
        for (const [name, covered] of await coveredNames(page)) expect(covered, `${where}: ${name} can be read`).toBeLessThan(0.02);

        // The row as it was: only the names without a picture, in the plate itself.
        await row.evaluate(cast => {
            const old = document.createElement('div');
            old.className = 'bk-test-old-cast';
            old.style.cssText = 'display:flex;flex-wrap:wrap;gap:.375rem';
            old.append(...['Bryony Sallow', 'Kit Arkwright'].map(name => {
                const label = document.createElement('span');
                label.textContent = name;
                label.style.padding = '.25rem .5rem';
                return label;
            }));
            // The names may have moved onto the stage itself, so take their place in the plate.
            const wrap = cast.closest('.bk-table-view').querySelector('.bk-stage-cast-wrap');
            wrap.hidden = true;
            wrap.after(old);
        });
        const before = await steady();
        await page.evaluate(() => {
            const old = document.querySelector('.bk-test-old-cast');
            old.previousElementSibling.hidden = false;
            old.remove();
        });
        await steady();
        for (const [i, sprite] of now.entries()) {
            for (const [edge, value] of Object.entries(sprite)) expect(Math.abs(value - before[i][edge]), `${where}: figure ${i + 1} keeps its ${edge}`).toBeLessThanOrEqual(0.5);
        }
        const text = await open(page);
        expect(Math.max(text.over, text.cut), where).toBeLessThanOrEqual(1);
        if (zoom === '125%') await screenshot(page, info, `phone-stage-cast-names-${width}`);
    }
    // Hold the writing phase on the same stage and with the same cast, without starting another turn.
    await page.setViewportSize({ width: 360, height: 640 });
    const original = await row.evaluate(cast => {
        const table = cast.closest('.bk-table-view');
        const root = table.closest('#bk-root');
        const before = [root.dataset.bkLayout, table.dataset.bkPhase];
        document.documentElement.style.fontSize = '150%';
        root.dataset.bkLayout = 'phantom-stage';
        table.dataset.bkPhase = 'narrating';
        return before;
    });
    await steady();
    await expect(row.locator('span')).toHaveText(['Alhaitham', 'Kris', 'Bryony Sallow', 'Kit Arkwright']);
    await expect.poll(() => row.evaluate(cast => {
        const stage = cast.closest('.bk-stage');
        const actors = [...stage.querySelectorAll('.bk-actor-slot[data-bk-fit="head"]:not([hidden])')];
        const faces = actors.filter(actor => getComputedStyle(actor).visibility !== 'hidden').map(actor => {
            const box = actor.getBoundingClientRect();
            const [x, y, size] = ['x', 'y', 's'].map(name => parseFloat(actor.style.getPropertyValue(`--bk-head-${name}`)));
            return { x: box.left + x, top: box.top + y, size };
        });
        const room = stage.getBoundingClientRect();
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(room.width);
        canvas.height = Math.ceil(room.height);
        const paint = canvas.getContext('2d');
        for (const actor of actors) {
            const image = actor.querySelector('img');
            if (!image?.naturalWidth || getComputedStyle(image).visibility !== 'visible') continue;
            const box = image.getBoundingClientRect();
            const bounds = [box.left - room.left, box.top - room.top, box.width, box.height];
            if (actor.dataset.bkCutout === 'true') paint.drawImage(image, ...bounds);
            else paint.fillRect(...bounds);
        }
        const covered = [...cast.children].some(label => {
            const text = document.createRange();
            text.selectNodeContents(label);
            return [...text.getClientRects()].some(box => {
                const x = Math.ceil(box.left - room.left), y = Math.ceil(box.top - room.top);
                const width = Math.floor(box.right - room.left) - x, height = Math.floor(box.bottom - room.top) - y;
                return x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height
                    || (width > 0 && height > 0 && paint.getImageData(x, y, width, height).data.some((value, i) => i % 4 === 3 && value > 100));
            });
        });
        return { faces: faces.length, covered };
    }), { message: 'at 150%, writing keeps every cast name on stage and clear of the painted figures' }).toEqual({ faces: 2, covered: false });
    await row.evaluate((cast, [layout, phase]) => {
        const table = cast.closest('.bk-table-view');
        table.closest('#bk-root').dataset.bkLayout = layout;
        table.dataset.bkPhase = phase;
    }, original);
    await page.setViewportSize({ width: 393, height: 852 });
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await settle(page);
}

async function toFirst(page, phone) {
    while (!await pager(page, 'prev').isDisabled()) await press(page, pager(page, 'prev'), phone);
    await settle(page);
}

const prose = text => text.replace(/\s+/g, ' ').trim();

async function swipeNext(page) {
    const touch = await page.context().newCDPSession(page);
    const { x, y, width, height } = await page.locator(ACTIVE).boundingBox();
    const sendTouch = (type, fraction) => touch.send('Input.dispatchTouchEvent', {
        type, touchPoints: fraction === undefined ? [] : [{ x: x + width * fraction, y: y + height / 2, id: 1 }],
    });
    try {
        await sendTouch('touchStart', 0.85);
        for (let step = 1; step <= 10; step++) {
            await sendTouch('touchMove', 0.85 - step * 0.063);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        }
        await sendTouch('touchEnd');
    } finally {
        await touch.detach();
    }
}

async function largeText(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await openStudioTab(page, 'stage-type', phone);
    const size = page.getByRole('slider', { name: 'Text size', exact: true });
    const max = await size.getAttribute('max');
    if (!await size.isEnabled()) await press(page, size.locator('..').locator('.bk-studio-word'), phone);
    await size.press('End');
    await expect(size).toHaveValue(max);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await settled(page);
    await closeStageCard(page, phone);
}

async function openTalk(page, phone) {
    await goToChoicesPage(page, phone);
    await press(page, page.locator(ACTIVE).getByRole('button', { name: 'Talk to Beau' }), phone);
    // The ordinary choices stay on screen until the conversation has its own pages.
    await expect(page.locator(`${ROOT} .bk-story-pager .bk-talk-line`).first()).toBeAttached();
    await settled(page);
    await goToChoicesPage(page, phone);
}

async function sidewaysTalk(page, phone, info) {
    await page.setViewportSize({ width: 852, height: 393 });
    await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-paged-talk', 'true');
    const read = [];
    await turnTo(page, phone, 'Beau swivels an ear.');
    while ((await open(page)).kind === 'talk') {
        const slide = await open(page);
        expect(slide.fullContent).toBe(false);
        expect(Math.max(slide.over, slide.cut), slide.text).toBeLessThanOrEqual(1);
        read.push(slide.text);
        await press(page, pager(page, 'next'), phone);
    }
    expect(read.length).toBeGreaterThan(1);
    expect(prose(read.join(' '))).toBe(prose(ANSWER.replaceAll('*', '')));
    await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
    await settle(page);
    let controls = 0;
    let last;
    const places = new Set();
    while ((await open(page)).kind === 'choices') {
        await expect.poll(async () => Math.max((await open(page)).over, (await open(page)).cut)).toBeLessThanOrEqual(1);
        places.add(await page.locator(`${ROOT} .bk-story-pager`).evaluate(host => JSON.stringify(['.bk-pager-prev', '.bk-pager-next']
            .map(name => host.querySelector(name).getBoundingClientRect()).map(({ x, y, width, height }) => [x, y, width, height].map(Math.round)))));
        const slide = await open(page);
        expect(slide.fullContent).toBe(false);
        expect(Math.max(slide.over, slide.cut)).toBeLessThanOrEqual(1);
        for (const choice of await page.locator(`${ACTIVE} .bk-choices button:enabled`).all()) {
            await choice.tap({ trial: true });
            last = choice;
            controls++;
        }
        if (!await pager(page, 'next').isEnabled()) break;
        await press(page, pager(page, 'next'), phone);
    }
    expect(controls).toBeGreaterThan(0);
    expect([...places], 'Previous and Next stay where they are').toHaveLength(1);
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await screenshot(page, info, 'talk-sideways-controls');
    // One tap on Own action is enough: the field, Cancel and Send are there at once.
    const own = page.locator(`${ROOT} .bk-story-pager .bk-talk-own button`).first();
    const sheet = page.locator(`${ROOT} dialog.bk-action-sheet[open]`);
    for (const size of ['24px', '16px']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
        await settle(page);
        await goToChoice(page, own, phone);
        await press(page, own, phone);
        const field = sheet.getByRole('textbox', { name: 'Write your own action' });
        await expect(field).toBeFocused();
        await field.pressSequentially('I listen.');
        for (const control of [field, sheet.locator('.bk-free-action-cancel'), sheet.locator('.bk-free-action-submit')]) {
            await expect(control).toBeInViewport({ ratio: 1 });
            await control.tap({ trial: true });
        }
        expect(await sheet.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
        await screenshot(page, info, `talk-sideways-own-action-${parseInt(size)}`);
        await press(page, sheet.locator('.bk-free-action-cancel'), phone);
        await expect(sheet).toHaveCount(0);
        await expect(own).toBeInViewport({ ratio: 0.99 });

        // Sending puts the sheet away and shows who is thinking; a refused line brings the sheet and its words back.
        const held = Promise.withResolvers();
        const move = url => /\/campaigns\/[^/]+\/choose$/.test(url.pathname);
        await page.route(move, async route => {
            await held.promise;
            await route.fulfill({ status: 500, json: { error: 'The line was not taken.' } });
        });
        await press(page, own, phone);
        await field.fill('I listen at the door.');
        await press(page, sheet.locator('.bk-free-action-submit'), phone);
        const thinking = page.locator(`${ACTIVE} .bk-talk-wait`);
        await expect(thinking).toBeInViewport({ ratio: 0.99 });
        await expect(page.locator(`${ROOT} dialog.bk-action-sheet`)).toBeHidden();
        expect(await thinking.evaluate(node => {
            const { left, top, width, height } = node.getBoundingClientRect();
            return node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        }), 'nothing covers the waiting line').toBe(true);
        const waiting = await open(page);
        expect(waiting.fullContent).toBe(false);
        expect(Math.max(waiting.over, waiting.cut)).toBeLessThanOrEqual(1);
        await screenshot(page, info, `talk-sideways-thinking-${parseInt(size)}`);
        held.resolve();
        await expect(field).toHaveValue('I listen at the door.');
        await expect(field).toBeEnabled();
        await expect(sheet.getByText('Could not send right now')).toBeVisible();
        await page.unroute(move);
        await field.fill('');
        await press(page, sheet.locator('.bk-free-action-cancel'), phone);
        await expect(sheet).toHaveCount(0);
        await goToChoice(page, own, phone);
    }
    await page.setViewportSize({ width: 393, height: 852 });

    // Upright the sheet stays open while a line is answered, and says who is thinking.
    const upright = page.locator(`${ROOT} .bk-story-pager .bk-act-speak-pill`).first();
    const name = (await page.locator(`${ROOT} .bk-story-pager .bk-talk-head strong`).first().textContent()).trim();
    for (const size of ['16px', '24px']) {
        await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
        await settle(page);
        const held = Promise.withResolvers();
        const move = url => /\/campaigns\/[^/]+\/choose$/.test(url.pathname);
        await page.route(move, async route => {
            await held.promise;
            await route.fulfill({ status: 500, json: { error: 'The line was not taken.' } });
        });
        await goToChoice(page, upright, phone);
        await press(page, upright, phone);
        await sheet.getByRole('textbox', { name: 'Write your own action' }).fill('I listen at the door.');
        await press(page, sheet.locator('.bk-free-action-submit'), phone);
        const note = sheet.getByRole('alert').filter({ visible: true });
        await expect(note).toHaveText(`${name} Thinking`);
        for (const node of [note, sheet.locator('.bk-free-action-cancel'), sheet.locator('.bk-free-action-submit')]) await expect(node).toBeInViewport({ ratio: 1 });
        await screenshot(page, info, `talk-upright-thinking-${parseInt(size)}`);
        held.resolve();
        await expect(note).toHaveText(/^Could not send right now/);
        await page.unroute(move);
        await sheet.getByRole('textbox', { name: 'Write your own action' }).fill('');
        await press(page, sheet.locator('.bk-free-action-cancel'), phone);
        await expect(sheet).toHaveCount(0);
    }
}

async function keepTypingInTalk(page, sheet) {
    const field = sheet.getByRole('textbox', { name: 'Write your own action' });
    const send = sheet.getByRole('button', { name: 'Send', exact: true });
    await expect(field).toBeFocused();
    await field.pressSequentially('I listen at the door.');
    const seed = await field.inputValue();
    await field.evaluate(node => {
        const track = document.querySelector('#bk-root .bk-story-pager .bk-pages');
        const draft = window.bkTyping = { field: node, redraws: 0 };
        draft.watch = new window.MutationObserver(records => { draft.redraws += records.length; });
        draft.watch.observe(track, { subtree: true, attributes: true, attributeFilter: ['data-bk-active'] });
    });
    await page.setViewportSize({ width: 393, height: 470 });
    await settle(page);
    const firstHeight = (await field.boundingBox()).height;
    const more = '\nI look back to make sure Beau is still there.\nThen I stay still and listen for footsteps.';
    await page.keyboard.insertText(more);
    await field.press('ArrowLeft');
    await settle(page);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(seed + more);
    expect((await field.boundingBox()).height).toBeGreaterThan(firstHeight);
    expect(await field.evaluate(node => ({
        same: node === window.bkTyping.field,
        start: node.selectionStart,
        end: node.selectionEnd,
        redraws: window.bkTyping.redraws,
    }))).toEqual({ same: true, start: seed.length + more.length - 1, end: seed.length + more.length - 1, redraws: 0 });
    await expect(field).toBeInViewport({ ratio: 1 });
    await expect(send).toBeInViewport({ ratio: 1 });
    await send.tap({ trial: true });

    await field.blur();
    await expect.poll(() => page.evaluate(() => window.bkTyping.redraws)).toBeGreaterThan(0);
    await page.setViewportSize({ width: 393, height: 852 });
    await settle(page);
    await field.fill('');
    await page.evaluate(() => {
        window.bkTyping.watch.disconnect();
        delete window.bkTyping;
    });
    const slide = await open(page);
    expect(slide.kind).toBe('choices');
    expect(slide.fullContent).toBe(false);
    expect(Math.max(slide.over, slide.cut)).toBeLessThanOrEqual(1);
}

async function readTalk(page, phone, sprites, info) {
    const fits = async kind => {
        const slide = await open(page);
        expect(slide.kind).toBe(kind);
        expect(slide.fullContent).toBe(false);
        expect(Math.max(slide.over, slide.cut), slide.text).toBeLessThanOrEqual(1);
    };
    const firstControl = page.locator(`${ACTIVE} ${phone ? '.bk-act-speak-pill' : '.bk-say-pill'}`).first();
    if (phone) {
        await goToChoice(page, page.locator(`${ROOT} .bk-story-pager .bk-act-speak-pill`).first(), phone);
        await expect(firstControl).toBeInViewport({ ratio: 1 });
        const original = page.viewportSize();
        await page.setViewportSize({ ...original, height: original.height - 96 });
        await expect(firstControl).toBeInViewport({ ratio: 1 });
        await fits('choices');
        await page.setViewportSize(original);
        await expect(firstControl).toBeInViewport({ ratio: 1 });
        await fits('choices');
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-more-below`)).toBeHidden();
    } else {
        for (let n = 0; !await firstControl.count() && n < 8; n++) await press(page, pager(page, 'next'), phone);
    }
    await press(page, firstControl, phone);
    if (phone) {
        const sheet = page.locator('dialog.bk-action-sheet');
        await test.step('keeps the focused Talk draft and Send in view while the keyboard reduces space', () => keepTypingInTalk(page, sheet));
        await press(page, sheet.locator('#bk-action-tab-say'), phone);
        await sheet.locator('#bk-say-input').fill(QUESTION);
        await press(page, sheet.locator('.bk-say-send'), phone);
    } else {
        const input = page.locator(`${ROOT} .bk-say-bar #bk-say-input`).first();
        await input.fill(QUESTION);
        await input.press('Enter');
    }
    await expect(page.locator(`${ROOT} .bk-talk-log .bk-say`).first()).toContainText('Beau swivels an ear.', { timeout: 30000 });
    const focused = page.locator(`${ROOT} .bk-actor-slot[data-bk-speaking='true'] img`);
    if (!phone) {
        await expect(page.locator(`${ACTIVE} .bk-talk-log .bk-spoken-line`)).toContainText(QUESTION);
        await expect(page.locator(`${ACTIVE} .bk-talk-log .bk-say`)).toHaveText(prose(ANSWER.replaceAll('*', '')), { useInnerText: true });
        await screenshot(page, info, 'talk-large-desktop');
        return;
    }

    await expect(page.locator(`${ACTIVE} .bk-spoken-line`)).toHaveText(`‘${QUESTION}’`);
    await expect(focused).toHaveAttribute('src', new RegExp(sprites.Kris[0]));
    await screenshot(page, info, 'talk-large-phone-player');
    await swipeNext(page);
    await expect(page.locator(`${ACTIVE} .bk-say`)).toContainText('Beau swivels an ear.');
    const words = [];
    while ((await open(page)).kind === 'talk') {
        const current = await open(page);
        expect(current.fullContent).toBe(false);
        expect(Math.max(current.over, current.cut), current.text).toBeLessThanOrEqual(1);
        expect(current.oneRow).toBe(true);
        await expect(focused).toHaveAttribute('src', new RegExp(sprites.Beau[0]));
        words.push(current.text);
        if (words.length === 1) await screenshot(page, info, 'talk-large-phone-beau');
        if (words.length === 2) {
            // Another size of page lays the reply out again, and the reader still starts at the same word.
            const original = page.viewportSize();
            for (const height of [original.height - 96, original.height + 48]) {
                await page.setViewportSize({ ...original, height });
                await settle(page);
                const start = (await open(page)).text;
                expect(start.length).toBeGreaterThan(0);
                expect(start.slice(0, 24), `the place at ${height} px`).toBe(current.text.slice(0, 24));
            }
            await page.setViewportSize(original);
            await expect.poll(async () => (await open(page)).text).toBe(current.text);
            await comeBack(page, phone);
            await expect.poll(async () => (await open(page)).text).toBe(current.text);
            await expect(focused).toHaveAttribute('src', new RegExp(sprites.Beau[0]));
        }
        await press(page, pager(page, 'next'), phone);
    }
    expect(words.length).toBeGreaterThan(2);
    expect(prose(words.join(' '))).toBe(prose(ANSWER.replaceAll('*', '')));
    while ((await open(page)).kind === 'choices') {
        await fits('choices');
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-more-below`)).toBeHidden();
        if (!await pager(page, 'next').isEnabled()) break;
        await press(page, pager(page, 'next'), phone);
    }
}

/** Reads the open turn from its first page to its last. Nothing may scroll, and every word comes once, in order. */
async function readAll(page, id, phone, check = async () => {}) {
    await toFirst(page, phone);
    const read = [];
    const speech = [];
    for (;;) {
        await settle(page);
        const now = await open(page);
        await check(now);
        if (now.kind === 'choices' || now.kind === 'talk') break;
        if (now.tag === 'narrate') expect({ who: now.who, hasPortrait: now.hasPortrait }).toEqual({ who: '', hasPortrait: false });
        if (phone) expect({ over: now.over <= 1, cut: now.cut <= 1, oneRow: now.oneRow }, `${now.who}: ${now.text}`).toEqual({ over: true, cut: true, oneRow: true });
        if (now.text.includes('He was asleep on it.')) {
            expect(now.text).toContain('Kit folds his arms. "He was asleep on it."');
            expect(now.text).not.toContain('‘Kit');
        } else {
            expect(now.text).not.toMatch(/\*|["“”]/);
        }
        const text = now.tag === 'say' || now.tag === 'player' ? now.text.replace(/^‘(.*)’$/s, '$1') : now.text;
        if (now.who.startsWith(ALHAITHAM.name) && SAID.includes(text) && text) speech.push({ ...now, text });
        read.push(text);
        await press(page, pager(page, 'next'), phone);
        await expect.poll(async () => (await open(page)).text).not.toBe(now.text);
    }
    const view = await send(page, 'GET', `/campaigns/${id}`);
    const source = view.state.opening.lines.map(({ text }) => {
        if (text === TOLD) return TOLD.replaceAll('*', '');
        if (text === SAID) return SAID.slice(1, -1);
        if (text === '*Kit folds his arms.* "He was asleep on it."') return 'Kit folds his arms. "He was asleep on it."';
        return text;
    });
    expect(prose(read.join(' '))).toBe(prose(source.join(' ')));
    expect(prose(speech.map(part => part.text).join(' '))).toBe(SAID.slice(1, -1));
    expect(new Set(speech.map(part => part.speakerKey)).size).toBe(1);
    expect(speech.every(part => part.speakerKey && part.tone === 'exclaim')).toBe(true);
    if (phone) {
        expect(speech.length).toBeGreaterThan(1);
        expect(speech.map(part => part.part)).toEqual(speech.map((_, i) => `${i + 1}/${speech.length}`));
    } else {
        expect(speech.map(part => part.part)).toEqual([undefined]);
    }
}

/** Turns to the first page of the person's line that holds `words`. */
async function turnTo(page, phone, words) {
    await toFirst(page, phone);
    while (!(await open(page)).text.includes(words)) {
        await expect(pager(page, 'next'), `Next page while looking for '${words}'`).toBeEnabled();
        await press(page, pager(page, 'next'), phone);
        await settle(page);
    }
}

async function personaAcrossLayouts(page, initials) {
    const actor = page.locator(`${ROOT} .bk-actor-slot[data-bk-actor-id="pc"]`);
    for (const layout of LAYOUTS) {
        await page.evaluate(value => { document.querySelector('#bk-root').dataset.bkLayout = value; }, layout);
        await settle(page);
        await expect(page.locator('#bk-root'), 'the layout under test is the one in use').toHaveAttribute('data-bk-layout', layout);
        // NVL Overlay shows one person during narration, and it may be the other one.
        if (layout === 'nvl-overlay' && await page.locator(`${ROOT} .bk-stage-actors .bk-actor-slot:visible:not([data-bk-actor-id="pc"])`).count()) {
            await expect(actor).toBeHidden();
            continue;
        }
        await expect(actor, layout).toBeVisible();
        await expect(actor).toHaveAttribute('data-bk-speaking', 'false');
        await expect(page.locator(`${ACTIVE} .bk-bubble-head`)).toHaveCount(0);
        if (initials) {
            await expect(actor).toHaveAttribute('data-bk-initials', initials);
            const badge = await actor.evaluate(slot => {
                const style = getComputedStyle(slot, '::after');
                return { text: style.content, size: parseFloat(style.width) };
            });
            expect(badge.text).toBe(`"${initials}"`);
            expect(badge.size).toBeGreaterThan(0);
            await expect.poll(() => actor.evaluate(slot => {
                const style = getComputedStyle(slot, '::after');
                const { left, top } = slot.getBoundingClientRect();
                const x = left + slot.clientLeft + parseFloat(style.left);
                const y = top + slot.clientTop + parseFloat(style.top);
                const size = parseFloat(style.width);
                const stage = slot.closest('.bk-stage').getBoundingClientRect();
                const other = [...slot.parentElement.querySelectorAll('.bk-actor-slot[data-bk-fit="head"]')].find(node => node.getClientRects().length);
                const at = name => parseFloat(other.style.getPropertyValue(`--bk-head-${name}`));
                const face = other && { x: other.getBoundingClientRect().left + at('x'), y: other.getBoundingClientRect().top + at('y'), size: at('s') };
                return {
                    opacity: getComputedStyle(slot).opacity,
                    onStage: x >= stage.left - 1 && x + size <= stage.right + 1 && y >= stage.top - 1 && y + size <= stage.bottom + 1,
                    clearOfFace: !face || x >= face.x + 0.4 * face.size || x + size <= face.x - 0.4 * face.size || y >= face.y + face.size || y + size <= face.y,
                };
            }), { message: `${layout}: the initials are seen beside the other face` }).toEqual({ opacity: '1', onStage: true, clearOfFace: true });
        } else {
            await expect(actor.locator('img')).toBeVisible();
            await expect.poll(() => actor.locator('img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
        }
    }
    await page.evaluate(() => { document.querySelector('#bk-root').dataset.bkLayout = 'classic-adv'; });
}

/** The share of the smaller face area that the two people on stage have in common. */
const sharedFace = page => page.evaluate(() => {
    const faces = [...document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot')]
        .filter(slot => slot.getClientRects().length && slot.dataset.bkFit === 'head' && slot.querySelector('img'))
        .map(slot => {
            const at = name => parseFloat(slot.style.getPropertyValue(`--bk-head-${name}`));
            const { left, top } = slot.getBoundingClientRect();
            const size = at('s');
            return { left: left + at('x') - 0.4 * size, top: top + at('y'), width: 0.8 * size, height: size };
        });
    if (faces.length !== 2) return `${faces.length} faces`;
    const [a, b] = faces;
    const wide = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
    const high = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
    return Math.max(0, wide) * Math.max(0, high) / Math.min(a.width * a.height, b.width * b.height);
});

// Where the lower lids and the chin sit in each drawing, as shares of its height.
const EYES = { 'mecha-kris': 0.164, beau: 0.101 };
const CHINS = { 'mecha-kris': 0.222, beau: 0.158 };
const DRAWINGS = { 'mecha-kris': 'fixtures/bk-stage/mecha-kris-neutral.webp', beau: '../public/img/boxes-and-kitties/core/gm-beau-neutral.webp' };

/** Everybody on the stage of a choices page against the box with the question. `people` names the drawing in each place. */
const facesOverChoices = (page, people) => page.evaluate(([people, chins, eyes]) => {
    const box = document.querySelector('#bk-root .bk-manuscript').getBoundingClientRect();
    const list = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
    return [...document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot')].filter(slot => slot.getClientRects().length && ['head', 'initials'].includes(slot.dataset.bkFit)).map(slot => {
        const at = name => parseFloat(slot.style.getPropertyValue(`--bk-head-${name}`));
        const stage = slot.getBoundingClientRect();
        const who = slot.dataset.bkFit === 'head' ? people[slot.classList.contains('bk-actor-secondary') ? 1 : 0] : 'initials';
        const art = slot.querySelector('img').getBoundingClientRect();
        const top = stage.top + at('y');
        const chin = who === 'initials' ? top + at('s') : art.top + chins[who] * art.height;
        const middle = stage.left + at('x');
        const over = box.top < stage.bottom - 1 && box.left < middle + 0.4 * at('s') && box.right > middle - 0.4 * at('s');
        return {
            who, place: slot.classList.contains('bk-actor-secondary') ? 'secondary' : 'primary', over, room: Math.round(box.top - stage.top), face: Math.round(chin - top), top: Math.round(top - stage.top),
            covered: over ? Math.max(0, Math.round(chin - box.top)) : 0,
            eyes: over ? Math.max(0, Math.round((who === 'initials' ? top + 0.65 * at('s') : art.top + eyes[who] * art.height) - box.top)) : 0,
            list: [list?.clientHeight, list?.scrollHeight],
            foot: over && who !== 'initials' ? Math.round(Math.min(art.bottom, stage.bottom) - box.top) : null,
        };
    });
}, [people, CHINS, EYES]);

// Each eye in the drawings: left, top, right and bottom, as shares of its width and height.
const EYE_BOXES = {
    'mecha-kris': [[0.44, 0.138, 0.49, 0.158], [0.54, 0.133, 0.59, 0.153]],
    beau: [[0.53, 0.093, 0.557, 0.102], [0.577, 0.088, 0.612, 0.098]],
};

/** How much of each eye shows through the box with the question: 1 is bare, 0 is behind a button. The box's own top is see-through, so its edge cannot tell. */
async function eyesShowing(page, place, who) {
    const art = await slot(page, place).evaluate(img => { const { left, top, width, height } = img.getBoundingClientRect(); return { left, top, width, height }; });
    const clips = EYE_BOXES[who].map(([left, top, right, bottom]) => ({
        x: Math.round(art.left + left * art.width), y: Math.round(art.top + top * art.height),
        width: Math.round((right - left) * art.width), height: Math.round((bottom - top) * art.height),
    }));
    const take = async () => {
        const shots = [];
        for (const clip of clips) shots.push((await page.screenshot({ clip, animations: 'disabled', scale: 'css' })).toString('base64'));
        return shots;
    };
    const box = page.locator(`${ROOT} .bk-manuscript`);
    const covered = await take();
    await box.evaluate(node => node.style.setProperty('opacity', '0', 'important'));
    const bare = await take();
    await box.evaluate(node => node.style.removeProperty('opacity'));
    return page.evaluate(async ([covered, bare]) => {
        const greys = async shot => {
            const image = await createImageBitmap(new Blob([Uint8Array.from(atob(shot), char => char.charCodeAt(0))], { type: 'image/png' }));
            const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(0, 0, image.width, image.height);
            return Array.from({ length: data.length / 4 }, (_, at) => 0.3 * data[at * 4] + 0.59 * data[at * 4 + 1] + 0.11 * data[at * 4 + 2]);
        };
        const mean = list => list.reduce((sum, value) => sum + value, 0) / list.length;
        const shares = [];
        for (const [at, shot] of covered.entries()) {
            const [over, under] = [await greys(shot), await greys(bare[at])];
            const [a, b] = [mean(over), mean(under)];
            const together = mean(over.map((value, i) => (value - a) * (under[i] - b)));
            shares.push(Math.round(100 * together / mean(under.map(value => (value - b) ** 2))) / 100);
        }
        return shares;
    }, [covered, bare]);
}

/** The layout as a player picks it, with its own character side; `scale` is the player's own Character size. */
const setLook = (page, phone, layout, zoom, scale = null) => page.evaluate(async ([layout, zoom, device, scale]) => {
    const { defaultUi, resolveUi, safeUi, spriteSize } = await import('/scripts/boxes-and-kitties/shared/ui-schema.js');
    const { applyLook } = await import('/scripts/boxes-and-kitties/look-css.js');
    const root = document.querySelector('#bk-root');
    const values = resolveUi(safeUi({ ...defaultUi(), preset: layout, desktopPreset: layout, phonePreset: layout }), { device });
    applyLook(root, values, layout);
    if (scale) root.dataset.bkSpriteSize = spriteSize({ ...values, stage: { ...values.stage, spriteScale: scale } }, layout);
    document.documentElement.style.fontSize = zoom;
}, [layout, zoom, phone ? 'phone' : 'desktop', scale]);

/**
 * On a choices page every face ends above the question: always on phones, and on desktop wherever there is room for it.
 * A desktop face taller than its room stands at the top of the stage with both eyes visible; its lower part may be covered.
 */
async function choicesClearFaces(page, info, phone, label, people, { layouts = LAYOUTS, zooms = ['100%', '125%'], both = false, scale = null } = {}) {
    const table = page.locator(`${ROOT} .bk-table-view`);
    for (const layout of layouts) {
        for (const zoom of zooms) {
            const where = `${label}, ${layout} at ${zoom} text`;
            await setLook(page, phone, layout, zoom, scale);
            await settle(page);
            await goToChoicesPage(page, phone);
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', layout);
            if (both) await page.evaluate(() => { for (const slot of document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot')) slot.dataset.bkSolo = 'keep'; });
            await expect(table).toHaveAttribute('data-bk-page-kind', 'choices');
            await expect.poll(async () => (await facesOverChoices(page, people)).filter(face => face.covered > 1 && (phone || face.room >= face.face + 8 || face.top > 2)), { message: `${where}: the question lies over a face`, timeout: 10000 }).toEqual([]);
            const faces = await facesOverChoices(page, people);
            expect(faces.length, where).toBeGreaterThan(both ? 1 : 0);
            // Only a face too tall for its room moves the dark top of Standing Stage's box, and only on desktop.
            const shaded = await page.locator(`${ROOT} .bk-manuscript`).evaluate(node => parseFloat(node.style.getPropertyValue('--bk-shade')) || 0);
            const tall = !phone && layout === 'standing-stage' ? faces.filter(face => face.covered > 1) : [];
            if (!tall.length) expect(shaded, `${where}: the box keeps its own shading`).toBe(0);
            else expect(shaded, `${where}: the box is dark below the eyes`).toBeGreaterThanOrEqual(Math.max(...tall.map(face => face.eyes)));
            for (const face of faces) if (face.foot !== null) expect(face.foot, `${where}: the drawing ends behind the box`).toBeGreaterThan(20);
            console.log(`Faces over choices: ${where}: ${JSON.stringify(faces)}`);
            await screenshot(page, info, `choices-faces-${label}-${phone ? 'phone' : 'desktop'}-${layout}-${zoom.slice(0, -1)}`);
            for (const face of faces.filter(face => face.covered > 1 && face.who !== 'initials')) {
                const eyes = await eyesShowing(page, face.place, face.who);
                console.log(`Eyes over choices: ${where}: ${face.who} ${JSON.stringify(eyes)}`);
                expect.soft(Math.min(...eyes), `${where}: both of ${face.who}'s eyes are visible`).toBeGreaterThanOrEqual(0.5);
            }
        }
    }
}

const SIZES = [[80, 0.7, 0.95], [120, 1.02, 1.6]];
for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    test(`Character size in Table Studio makes the Game Master smaller and larger on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const page = await ordinaryStory(app, phone, { gm: 'mecha-kris' });
        const range = page.locator(`${ROOT} [data-bk-field="stage.spriteScale"] input[type="range"]`);
        const head = () => page.locator(`${ROOT} .bk-actor-primary`).evaluate(node => parseFloat(node.style.getPropertyValue('--bk-head-s')));
        const preview = () => page.locator(`${ROOT} .bk-studio-preview [data-bk-fit="head"] img`).evaluate(img => img.getBoundingClientRect().width);
        const toStudio = async () => {
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
            await openStudioTab(page, 'stage-type', phone);
            await showStudioPreview(page, phone);
            await expect.poll(preview).toBeGreaterThan(0);
        };
        const toChoices = async () => {
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
            await goToChoicesPage(page, phone);
            await settle(page);
        };
        await settle(page);
        const usual = await head();
        await toStudio();
        const usualPreview = await preview();
        for (const [value, least, most] of SIZES) {
            await range.evaluate((node, value) => {
                node.value = String(value);
                node.dispatchEvent(new Event('input', { bubbles: true }));
                node.dispatchEvent(new Event('change', { bubbles: true }));
            }, value);
            await expect.poll(async () => JSON.stringify(await send(page, 'GET', '/settings')), { message: `${value} is saved` }).toContain(`"spriteScale":${value}`);
            const inside = share => share > least && share < most;
            await expect.poll(async () => inside(await preview() / usualPreview), { message: `the preview at ${value}` }).toBe(true);
            await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
            await toChoices();
            await expect.poll(async () => await head() / usual, { message: `the table at ${value}` }).toBeGreaterThan(least);
            expect(await head() / usual, `the table at ${value}`).toBeLessThan(most);
            const chosen = await head();
            console.log(`Character size on ${size}: ${value} gives ${chosen}, the default ${usual}`);
            const covered = (await facesOverChoices(page, ['mecha-kris'])).filter(face => face.covered > 1 && (phone || face.room >= face.face + 8 || face.top > 2));
            expect(covered, `the question lies over the face at ${value}`).toEqual([]);
            await screenshot(page, info, `character-size-${size}-${value}`);

            await page.reload();
            await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
            await openMode(page);
            await press(page, page.getByRole('button', { name: /^Continue / }).first(), phone);
            await toChoices();
            await expect.poll(async () => Math.abs(await head() - chosen), { message: `${value} survives a reload` }).toBeLessThan(1);
            await toStudio();
        }
    });
}

// Character size at its largest, with two people on stage (and solo Persona narration in phantom-stage).
const LARGEST = 120;
for (const [size, phone, layouts] of [['phone', true, ['phantom-stage', 'standing-stage', 'classic-adv']], ['desktop', false, ['standing-stage', 'classic-adv', 'storybook-folio']]]) {
    for (const [kind, gm, persona] of [['ordinary', 'mecha-kris', 'beau'], ['ordinary', 'beau', 'mecha-kris'], ['kamige', 'mecha-kris', 'beau']]) {
        test(`Character size at its largest leaves two people their faces and names in an ${kind} story with ${gm} on ${size}`, async ({ app }, info) => {
            test.setTimeout(300000);
            const page = kind === 'ordinary'
                ? await ordinaryStory(app, phone, { gm, pc: persona })
                : (await begin(app, phone, { artwork: { gm: DRAWINGS[gm], speaker: DRAWINGS[gm], persona: DRAWINGS[persona] } })).page;
            await page.emulateMedia({ reducedMotion: 'reduce' });
            const label = `largest-${kind}-${gm}`;
            const testLayouts = phone && kind === 'kamige' ? ['phantom-stage', 'standing-stage'] : layouts;
            for (const layout of testLayouts) {
                const where = `${label}, ${layout} on ${size}`;
                await setLook(page, phone, layout, '100%', LARGEST);
                await settle(page);
                if (kind === 'kamige') await turnTo(page, phone, 'The rain came down');
                else await toFirst(page, phone);
                const soloOrdinary = kind === 'ordinary' && layout === 'phantom-stage';
                const head = () => page.locator(`${ROOT} .bk-actor-primary`).evaluate(node => parseFloat(node.style.getPropertyValue('--bk-head-s')));
                let large = 0;
                // Ordinary narration in a solo layout shows only the pictured Persona by product rule (two figures cannot
                // appear together there in a GM + pictured Persona story); verify solo Persona honestly here and cover
                // real two-person phone overlap at max size in standing-stage and classic-adv (plus kamige phantom-stage).
                if (soloOrdinary) {
                    await expect(page.locator(`${ROOT} .bk-stage-actors .bk-actor-slot:visible`), `${where}: solo narration shows only the pictured Persona`).toHaveCount(1);
                    await expect(page.locator(`${ROOT} .bk-actor-secondary[data-bk-persona-actor="true"]`), `${where}: pictured Persona takes the solo spot`).toBeVisible();
                    await expect(page.locator(`${ROOT} .bk-actor-primary`), `${where}: Game Master yields the solo spot`).toBeHidden();
                    await expect(page.locator(`${ROOT} .bk-stage-cast`), `${where}: ordinary narration shows no cast name bar`).toBeHidden();
                    await settleCssTransitions(page);
                    await screenshot(page, info, `${label}-${size}-${layout}-story`);
                    const soloFaces = await facesOverChoices(page, [gm, persona]);
                    expect(soloFaces.length, `${where}: one visible solo Persona face`).toBe(1);
                    expect.soft(Math.min(...soloFaces.map(face => face.top)), `${where}: solo Persona head is not cut at the top`).toBeGreaterThanOrEqual(0);
                    console.log(`Largest: ${where}: solo head starts at ${JSON.stringify(soloFaces.map(face => face.top))}`);
                } else {
                    await expect.poll(() => sharedFace(page), { message: `${where}: the faces on a story page`, timeout: 10000 }).toBeLessThanOrEqual(0.1);
                    await settleCssTransitions(page);
                    large = await head();
                    // Storybook Folio scrolls on a desktop, and the last press may have left the stage above the screen.
                    if (!phone) await page.locator(`${ROOT} .bk-stage-actors`).evaluate(node => node.scrollIntoView({ block: 'start' }));
                    await screenshot(page, info, `${label}-${size}-${layout}-story`);
                    const tops = (await facesOverChoices(page, [gm, persona])).map(face => face.top);
                    expect(tops.length, `${where}: both visible story faces are measured`).toBe(2);
                    expect.soft(Math.min(...tops), `${where}: no head is cut at the top`).toBeGreaterThanOrEqual(0);
                    const names = page.locator(`${ROOT} .bk-stage-cast > span:visible`);
                    console.log(`Largest: ${where}: heads start at ${JSON.stringify(tops)}, names ${JSON.stringify(await names.allTextContents())}`);
                    if (kind === 'kamige') {
                        await expect(names, `${where}: expected narration cast names are visible`).toHaveText(['Alhaitham', 'Kris', 'Bryony Sallow', 'Kit Arkwright']);
                        expect.soft(await namesOnFaces(page), `${where}: no name lies on a face`).toEqual([]);
                        for (const [name, covered] of await coveredNames(page)) expect.soft(covered, `${where}: ${name} can be read`).toBeLessThan(0.02);
                    } else {
                        await expect(page.locator(`${ROOT} .bk-stage-cast`), `${where}: ordinary narration shows no cast name bar`).toBeHidden();
                    }
                }

                await choicesClearFaces(page, info, phone, label, [gm, persona], { layouts: [layout], zooms: ['100%'], scale: LARGEST });
                const faces = await facesOverChoices(page, [gm, persona]);
                console.log(`Largest: ${where}: ${faces.length} on the choices page`);
                expect(faces.length, `${where}: expected visible faces on choices page`).toBe(layout === 'phantom-stage' ? 1 : 2);
                expect.soft(Math.min(...faces.map(face => face.top)), `${where}: no head is cut above the choices`).toBeGreaterThanOrEqual(0);
                if (faces.length === 2) expect.soft(await sharedFace(page), `${where}: the faces on a choices page`).toBeLessThanOrEqual(0.1);
                // Only a pair without room for its eyes gives up the extra size, and only on that page.
                if (faces.length === 2 && faces.every(face => !face.over || face.room >= face.face + 8)) expect.soft(Math.abs(await head() - large), `${where}: the pair keeps the largest size`).toBeLessThanOrEqual(1);
                console.log(`Largest: ${where}: head ${large} on the story page, ${await head()} on the choices page`);
                expect(Number(await page.locator(ROOT).getAttribute('data-bk-sprite-size')), `${where}: the size is still the largest`).toBeGreaterThan(1);
            }
        });
    }
}

test('Character size at its largest leaves a Game Master who stands alone his eyes above a full list of choices on desktop', async ({ app }, info) => {
    test.setTimeout(300000);
    const page = await ordinaryStory(app, false, { gm: 'mecha-kris' });
    await choicesClearFaces(page, info, false, 'largest-alone', ['mecha-kris', 'beau'], { layouts: ['standing-stage', 'classic-adv', 'pantheon-plaque'], zooms: ['100%'], scale: LARGEST });
});

/** The names of people that lie on somebody's face, from brow to chin. */
const namesOnFaces = page => page.evaluate(() => {
    const faces = [...document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot[data-bk-fit="head"]')].filter(slot => slot.getClientRects().length).map(slot => {
        const at = name => parseFloat(slot.style.getPropertyValue(`--bk-head-${name}`));
        const { left, top } = slot.getBoundingClientRect();
        const size = at('s');
        return { left: left + at('x') - 0.3 * size, right: left + at('x') + 0.3 * size, top: top + at('y'), bottom: top + at('y') + 0.85 * size };
    });
    return [...document.querySelectorAll('#bk-root .bk-stage-cast > span')].filter(name => {
        const box = name.getBoundingClientRect();
        return faces.some(face => box.left < face.right && box.right > face.left && box.top < face.bottom && box.bottom > face.top);
    }).map(name => name.textContent);
});

async function compareOrdinaryStage(app, info, phone) {
    const { page, id, sprites } = await begin(app, phone, {
        cast: [TAMSIN, OREN],
        persona: 'Viktor',
        artwork: { speaker: './fixtures/bk-stage/tamsin-duarte-neutral.webp', persona: './fixtures/bk-stage/viktor-novak-neutral.webp' },
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(page.viewportSize()).toEqual(phone ? { width: 393, height: 852 } : { width: 1280, height: 900 });
    const { state } = await send(page, 'GET', `/campaigns/${id}`);
    await send(page, 'POST', `/campaigns/${id}/save`, {
        seq: state.seq, slot: '1', replace: false, requestId: 'save-stage-proof', confirm: true,
    });
    const evidence = info.outputPath(phone ? 'phone-stage-proof' : 'desktop-stage-proof');
    fs.mkdirSync(evidence, { recursive: true });
    const shot = async name => {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(evidence, `${name}.png`), animations: 'disabled', scale: 'css' });
    };
    async function capture(label) {
        await comeBack(page, phone, async () => {
            await expect(page.getByRole('button', { name: /^Continue / }).first()).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-card-load-save`)).toBeVisible();
            await shot(`${label}-hall`);
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'Kneading You' }).first(), phone);
            await goToSetupStep(page, 'character', phone);
            await openSetupExtra(page, 'cast', phone);
            const tamsin = page.locator(`${ROOT} [data-cast-key="${TAMSIN.key}"]`);
            await expect(tamsin).toBeVisible();
            await tamsin.scrollIntoViewIfNeeded();
            await shot(`${label}-picker`);
            await press(page, page.locator(`${ROOT} .bk-setup .bk-back`), phone);
        });
        await turnTo(page, phone, 'The rain came down');
        const narr = await open(page);
        expect(narr.tag).toBe('narrate');
        if (label === 'after') {
            expect({ who: narr.who, hasPortrait: narr.hasPortrait }).toEqual({ who: '', hasPortrait: false });
            await expect(slot(page, 'secondary')).toHaveAttribute('src', new RegExp(sprites.Viktor[0]));
            await expect.poll(() => painted(page, slot(page, 'secondary'))).toBeGreaterThan(0.15);
        }
        await shot(`${label}-narration`);
        const narration = await page.locator(`${ACTIVE} .bk-bubble-text`).first().boundingBox();
        await turnTo(page, phone, 'Both can be true.');
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'classic-adv');
        await expect(page.locator(`${ROOT} .bk-talk-lines`)).toHaveCount(0);
        const { text, kind } = await open(page);
        const words = text.trim().replace(/^['‘“"]|['’”"]$/g, '');
        const speaker = page.locator(`${ACTIVE} .bk-bubble-name`);
        const role = page.locator(`${ACTIVE} .bk-bubble-role`);
        await expect(speaker).toHaveText(TAMSIN.name);
        // This fixture disables combat; the old label exposed a combat role anyway.
        await expect(role).toHaveText(label === 'before' ? 'striker' : 'Party');
        expect(words).toBe('Both can be true.');
        const boxes = {};
        for (const [which, name] of [['primary', TAMSIN.name], ['secondary', 'Viktor']]) {
            const image = slot(page, which);
            if (phone && label === 'before' && which === 'secondary' && !await image.isVisible()) continue;
            await expect(image).toHaveAttribute('src', new RegExp(sprites[name][0]));
            await expect(image.locator('..')).toHaveAttribute('data-bk-fit', 'head');
            await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
            const box = await image.boundingBox();
            expect(box, name).not.toBeNull();
            boxes[name] = box;
        }
        const pagerBar = await page.locator(`${ROOT} .bk-story-pager .bk-pager-bar`).boundingBox();
        await shot(label);
        return { speaker: await speaker.textContent(), role: await role.textContent(), text: words, kind, boxes, narration, pagerBar };
    }
    const after = await capture('after');
    const restoreStage = await useOriginalStage(page, info);
    let before;
    try {
        before = await capture('before');
    } finally {
        await restoreStage();
    }
    fs.writeFileSync(path.join(evidence, 'measurements.json'), JSON.stringify({ baseline: STAGE_BASELINE, viewport: page.viewportSize(), before, after }, null, 2));
    expect({ speaker: after.speaker, text: after.text, kind: after.kind }).toEqual({ speaker: before.speaker, text: before.text, kind: before.kind });
    if (phone) return;
    for (const [name, baseline] of Object.entries(before.boxes)) {
        for (const [edge, value] of Object.entries(baseline)) {
            expect(Math.abs(after.boxes[name][edge] - value), `${name} ${edge}: ${value}px before, ${after.boxes[name][edge]}px after`).toBeLessThanOrEqual(1);
        }
    }
}

for (const [size, phone] of [['desktop', false], ['phone', true]]) {
    test(`Classic ADV compares ordinary narration, speech, Hall and character picker on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        await compareOrdinaryStage(app, info, phone);
    });
}

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    test(`ordinary Boxes & Kitties shows the Persona's initials during narration in every layout on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await openMode(page);
        await beginCampaign(page, { phone, name: 'Wren Ashdown' });
        await toFirst(page, phone);
        for (let i = 0; (await open(page)).tag !== 'narrate' && i < 20; i++) await press(page, pager(page, 'next'), phone);
        expect((await open(page)).tag).toBe('narrate');
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-persona', 'auto');
        await personaAcrossLayouts(page, 'WA');
        await screenshot(page, info, `campaign-narration-initials-${size}`);
    });

    test(`long Talk uses the right portrait and keeps the reader's place on ${size}`, async ({ app }, info) => {
        test.setTimeout(420000);
        app.provider.mode.reply = body => {
            const prompt = body.messages.map(message => String(message.content)).join('\n');
            const content = /You write one reply spoken by one person/.test(prompt) ? ANSWER : '{}';
            return { id: 'long-talk', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] };
        };
        const { page, sprites } = await begin(app, phone, {
            openPage: (app, options) => openAccount(app, {
                ...options, activeConnection: true,
                configureSettings: saved => { options.configureSettings(saved); LIVE_SETTINGS(saved); },
            }),
        });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await largeText(page, phone);
        await openTalk(page, phone);
        await readTalk(page, phone, sprites, info);
        if (phone) await sidewaysTalk(page, phone, info);
        await turnTo(page, phone, 'Both can be true.');
        await expect(page.locator(`${ACTIVE} .bk-bubble-name`)).toHaveText('Alhaitham');
        await expect(page.locator(`${ROOT} .bk-actor-slot[data-bk-speaking="true"] img`)).toHaveAttribute('src', new RegExp(sprites.Alhaitham.join('|')));
    });

    test(`nobody hides another face while two people share the stage on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { page } = await begin(app, phone);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await toFirst(page, phone);
        await turnTo(page, phone, 'The rain came down');
        for (const layout of LAYOUTS) {
            for (const zoom of phone ? ['100%', '125%'] : ['100%']) {
                await page.evaluate(([layout, zoom]) => {
                    document.querySelector('#bk-root').dataset.bkLayout = layout;
                    document.documentElement.style.fontSize = zoom;
                }, [layout, zoom]);
                await settle(page);
                // NVL Overlay has room for one person beside its page.
                if (layout === 'nvl-overlay') await expect(page.locator(`${ROOT} .bk-stage-actors .bk-actor-slot:visible`)).toHaveCount(1);
                else await expect.poll(() => sharedFace(page), { message: `${layout} at ${zoom} text`, timeout: 10000 }).toBeLessThanOrEqual(0.1);
                await expect(page.locator(`${ROOT} .bk-stage-cast > span`)).toHaveText(['Alhaitham', 'Kris', 'Bryony Sallow', 'Kit Arkwright']);
                await settleCssTransitions(page);
                expect(await namesOnFaces(page), `${layout} at ${zoom} text: no name lies on a face`).toEqual([]);
                for (const [name, covered] of await coveredNames(page)) expect(covered, `${layout} at ${zoom} text: ${name} can be read`).toBeLessThan(0.02);
                await expect(page.locator('#bk-root'), 'the layout under test is still the one in use').toHaveAttribute('data-bk-layout', layout);
                await screenshot(page, info, `two-faces-${size}-${layout}-${zoom.slice(0, -1)}`);
            }
        }
    });

    for (const [gm, persona] of [['mecha-kris', 'beau'], ['beau', 'mecha-kris']]) {
        test(`the question on a kamige choices page leaves ${gm} his whole face on ${size}`, async ({ app }, info) => {
            test.setTimeout(420000);
            const { page } = await begin(app, phone, { artwork: { gm: DRAWINGS[gm], persona: DRAWINGS[persona] } });
            await toFirst(page, phone);
            await choicesClearFaces(page, info, phone, `kamige-${gm}`, [gm, persona]);

            // A story page leaves the figure where it stands; a taller or shorter box moves it with the stage's own glide.
            if (!phone) return;
            await page.evaluate(() => {
                document.querySelector('#bk-root').dataset.bkLayout = 'phantom-stage';
                document.documentElement.style.fontSize = '100%';
            });
            const primary = page.locator(`${ROOT} .bk-actor-primary`);
            await turnTo(page, phone, 'The rain came down');
            await expect(primary).not.toHaveAttribute('data-bk-lifted');
            await goToChoicesPage(page, phone);
            const box = page.locator(`${ROOT} .bk-manuscript`);
            await box.evaluate(node => { node.style.maxHeight = 'none'; node.style.height = '80%'; });
            await expect(primary).toHaveAttribute('data-bk-lifted', '');
            await expect(primary).toHaveAttribute('data-bk-fit-glide', '');
            await settleCssTransitions(page);
            const placement = await primary.evaluate(slot => {
                const img = slot.querySelector('img.bk-actor-sprite');
                const vars = getComputedStyle(slot);
                const sprite = getComputedStyle(img);
                const shift = sprite.translate === 'none' ? [0, 0] : sprite.translate.split(' ').map(Number.parseFloat);
                return {
                    x: Number.parseFloat(vars.getPropertyValue('--bk-x')),
                    y: Number.parseFloat(vars.getPropertyValue('--bk-y')),
                    left: sprite.left,
                    top: sprite.top,
                    translate: [shift[0] || 0, shift[1] || 0],
                    properties: sprite.transitionProperty,
                };
            });
            expect(placement.left).toBe('0px');
            expect(placement.top).toBe('0px');
            expect(placement.translate[0]).toBeCloseTo(placement.x, 1);
            expect(placement.translate[1]).toBeCloseTo(placement.y, 1);
            expect(placement.properties).not.toContain('inset');
            await box.evaluate(node => { node.style.height = '30%'; });
            await expect(primary).not.toHaveAttribute('data-bk-lifted');
            await expect(primary).toHaveAttribute('data-bk-fit-glide', '');
        });
    }

    test(`the question on an ordinary choices page leaves Beau his whole face on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await beginCampaign(page, { phone, name: 'Wren Ashdown', gm: 'beau' });
        await choicesClearFaces(page, info, phone, 'story-beau', ['beau', 'beau']);
    });

    test(`the question on an ordinary choices page leaves Mecha-Kris his whole face on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const page = await ordinaryStory(app, phone, { gm: 'mecha-kris' });
        await choicesClearFaces(page, info, phone, 'story-mecha-kris', ['mecha-kris', 'beau']);
        if (phone) return;

        // The question and the buttons keep their own dark ground where the box itself is lighter.
        await choicesClearFaces(page, info, phone, 'story-mecha-kris', ['mecha-kris', 'beau'], { layouts: ['standing-stage'], zooms: ['100%'] });
        await page.locator(`${ROOT} .bk-stage-actors`).evaluate(actors => {
            const bright = document.createElement('div');
            bright.className = 'bk-stage-bg';
            bright.style.background = '#fff';
            actors.before(bright);
        });
        await settle(page);
        await screenshot(page, info, 'choices-faces-story-mecha-kris-desktop-standing-stage-bright');
    });

    if (!phone) {
        for (const [gm, persona] of [['mecha-kris', 'beau'], ['beau', 'mecha-kris']]) {
            test(`the question on an ordinary choices page leaves ${gm} and a Persona drawn as ${persona} their eyes on ${size}`, async ({ app }, info) => {
                test.setTimeout(300000);
                const page = await ordinaryStory(app, phone, { gm, pc: persona });
                await choicesClearFaces(page, info, phone, `story-pair-${gm}`, [gm, persona], { layouts: ['standing-stage', 'classic-adv', 'phantom-stage', 'pantheon-plaque'], zooms: ['100%'], both: true });
            });
        }
    }

    if (!phone) test('every open page stands in its own place in every desktop layout, in the story, the choices and a Talk', async ({ app }, info) => {
        test.setTimeout(420000);
        const { page } = await begin(app, phone);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const beside = () => page.locator(ACTIVE).evaluate(slide => {
            const track = slide.parentElement.getBoundingClientRect();
            const box = slide.getBoundingClientRect();
            return Math.max(Math.abs(box.left - track.left), Math.abs(box.right - track.right));
        });
        const walk = async (layout, part) => {
            await toFirst(page, phone);
            const kinds = new Set();
            for (let i = 0; i < 60; i++) {
                await expect.poll(beside, { message: `${layout}, ${part}, page ${i + 1} is whole at both edges` }).toBeLessThanOrEqual(1);
                kinds.add((await open(page)).kind);
                if (await pager(page, 'next').isDisabled()) break;
                await press(page, pager(page, 'next'), phone);
            }
            await expect(pager(page, 'next'), `${layout}, ${part}: the last page is reached`).toBeDisabled();
            await expect(page.locator('#bk-root'), 'the layout under test is still the one in use').toHaveAttribute('data-bk-layout', layout);
            return kinds;
        };
        const dress = async layout => {
            await page.evaluate(id => { document.querySelector('#bk-root').dataset.bkLayout = id; }, layout);
            await settle(page);
        };
        for (const layout of LAYOUTS) {
            await dress(layout);
            expect([...await walk(layout, 'story')]).toContain('choices');
        }
        await openTalk(page, phone);
        for (const layout of LAYOUTS) {
            await dress(layout);
            await walk(layout, 'Talk');
            await screenshot(page, info, `page-place-talk-${layout}`);
        }
    });

    test(`everyone stands on the stage under his own name, and the whole scene can be read, on ${size}`, async ({ app }, info) => {
        test.setTimeout(420000);
        const { page, id, sprites } = await begin(app, phone);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await readAll(page, id, phone, now => rightPeople(page, now, sprites, phone));
        await turnTo(page, phone, 'The rain came down');
        if (phone) await checkNarrationPlate(page, info);
        await personaAcrossLayouts(page);
        await screenshot(page, info, `phone-stage-narration-cast-${size}`);
        await turnTo(page, phone, 'You ask where I was');
        await screenshot(page, info, `phone-stage-speaker-${size}`);

        // A talk left open belongs to its own page: turning back shows the people of the pages turned to.
        await openTalk(page, phone);
        await expect(slot(page, 'primary')).toHaveAttribute('src', new RegExp(sprites.Beau[0]));
        await turnTo(page, phone, 'You ask where I was');
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"] .bk-bubble-name`)).toHaveText('Alhaitham');
        await rightPeople(page, await open(page), sprites, phone);
        await screenshot(page, info, `phone-stage-talk-open-${size}`);
        await goToChoicesPage(page, phone);
        await expect(slot(page, 'primary')).toHaveAttribute('src', new RegExp(sprites.Beau[0]));

        if (phone) {
            const active = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
            const compose = active.locator('.bk-act-speak-pill');
            while (!await compose.count()) await press(page, pager(page, 'next'), phone);
            await press(page, compose, phone);
            const sheet = page.locator(`${ROOT} dialog.bk-say-sheet`);
            await press(page, sheet.locator('#bk-action-tab-say'), phone);
            const spoken = 'I heard the bell, Beau. Did you?';
            await sheet.locator('#bk-say-input').fill(spoken);
            await press(page, sheet.locator('.bk-say-done'), phone);
            await expect(sheet).toHaveCount(0);
            await settled(page);
            await turnTo(page, phone, spoken);
            await expect(active.locator('.bk-bubble-badge')).toHaveText('You said');
            await expect(page.locator(`${ROOT} .bk-actor-primary`)).toHaveAttribute('data-bk-speaking', 'false');
            await expect(slot(page, 'primary')).toHaveAttribute('src', new RegExp(sprites.Beau[0]));
            await expect(page.locator(`${ROOT} .bk-actor-secondary`)).toHaveAttribute('data-bk-speaking', 'true');
            await expect(slot(page, 'secondary')).toHaveAttribute('src', new RegExp(sprites.Kris[0]));
            expect((await open(page)).over).toBeLessThanOrEqual(1);
            await screenshot(page, info, 'phone-stage-you-said');

            await press(page, pager(page, 'next'), phone);
            await expect(active.locator('.bk-bubble-name')).toHaveText('Beau');
            await expect(page.locator(`${ROOT} .bk-actor-primary`)).toHaveAttribute('data-bk-speaking', 'true');
            await expect(slot(page, 'primary')).toHaveAttribute('src', new RegExp(sprites.Beau[0]));
            await expect(slot(page, 'secondary')).toHaveAttribute('src', new RegExp(sprites.Kris[0]));

            // The place is kept when the phone is turned over and back, and when the reader comes back later.
            await turnTo(page, phone, 'It closes the case');
            const { text } = await open(page);
            await page.setViewportSize({ width: 852, height: 393 });
            await expect(active.locator('.bk-bubble-text')).toContainText(text.replace(/[‘’]/g, '').trim().slice(0, 12));
            await expect.poll(() => page.locator(`${ROOT} .bk-table-view`).evaluate(table => {
                const bounds = selector => table.querySelector(selector).getBoundingClientRect();
                const place = bounds('.bk-stage-plate');
                const active = bounds('.bk-page[data-bk-active="true"]');
                const track = bounds('.bk-story-pager .bk-pages');
                return {
                    separate: place.right <= active.left + 1,
                    pageFits: active.top >= track.top - 1 && active.bottom <= track.bottom + 1,
                    controlsFit: ['.bk-pager-next', '.bk-reader', '.bk-tabs'].every(selector => {
                        const control = bounds(selector);
                        return control.height > 0 && control.bottom <= window.innerHeight + 1;
                    }),
                };
            })).toEqual({ separate: true, pageFits: true, controlsFit: true });
            await page.locator(`${ROOT} .bk-story-pager .bk-pager-next`).tap({ trial: true });
            await screenshot(page, info, 'phone-stage-landscape');
            await page.setViewportSize({ width: 393, height: 852 });
            await expect.poll(async () => (await open(page)).text).toBe(text);
            await press(page, page.getByRole('button', { name: 'Back to the Hall' }), phone);
            await press(page, page.getByRole('button', { name: /^Continue / }).first(), phone);
            await settled(page);
            await closeStageCard(page, phone);
            expect((await open(page)).text).toBe(text);
            await comeBack(page, phone);
            await expect.poll(async () => (await open(page)).text).toBe(text);

            await page.setViewportSize({ width: 360, height: 640 });
            await readAll(page, id, phone);
            await page.evaluate(() => {
                document.querySelector('#bk-root').style.setProperty('--bk-narration-size', '1.0625rem');
                document.documentElement.style.fontSize = '20px';
            });
            await readAll(page, id, phone);
            await screenshot(page, info, 'phone-stage-small-large-text');

            // A scene with only the pictured invitee and the Persona does not need the row.
            await page.route(url => url.pathname.endsWith(`/campaigns/${id}`), async route => {
                if (route.request().method() !== 'GET') return route.fallback();
                const response = await route.fetch();
                const json = await response.json();
                json.state.kamige.scene.present = [invitedPerson(ALHAITHAM).id];
                await route.fulfill({ response, json });
            });
            // The live stream would send the whole scene again.
            await page.route(url => url.pathname.endsWith(`/campaigns/${id}/stream`), route => route.abort());
            await comeBack(page, phone);
            await turnTo(page, phone, 'The rain came down');
            await expect(slot(page, 'primary')).toHaveAttribute('src', new RegExp(sprites.Alhaitham[0]));
            await expect(slot(page, 'secondary')).toHaveAttribute('src', new RegExp(sprites.Kris[0]));
            await expect(page.locator(`${ROOT} .bk-stage-cast`)).toBeHidden();
        }
    });

    test(`a sprite that does not load gives way to the person's own card picture on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { page, sprites } = await begin(app, phone);
        await page.route(url => sprites.Alhaitham.some(id => url.pathname.includes(id)), route => route.fulfill({ status: 503 }));
        await comeBack(page, phone);
        await turnTo(page, phone, 'Both can be true');
        await expect(slot(page, 'primary')).toHaveAttribute('src', /\/cast\/c-[a-f0-9]{20}\/portrait/);
        await expect.poll(() => painted(page, slot(page, 'primary'))).toBeGreaterThan(0.15);
        await screenshot(page, info, `phone-stage-card-${size}`);

        await page.route(/\/cast\/c-[a-f0-9]{20}\/portrait/, route => route.fulfill({ status: 503 }));
        await comeBack(page, phone);
        await turnTo(page, phone, 'Both can be true');
        await expect(crest(page)).toContainText('Alhaitham');
        await expect(crest(page)).toBeVisible();
        expect(await page.locator(`${ROOT} .bk-actor-slot:visible`).evaluateAll((nodes, gm) => nodes.filter(node => node.innerHTML.includes(gm) && getComputedStyle(node).opacity !== '0').length, sprites.Beau[0])).toBe(0);
    });

    test(`main characters invited at Setup stand in their own card pictures on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        const people = { Mira: [190, 60, 90], Tobin: [60, 90, 190] };
        for (const [name, colour] of Object.entries(people)) fs.writeFileSync(path.join(app.dataRoot, 'default-user', 'characters', `${name.toLowerCase()}.png`), card(name, colour));
        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'Kneading You' }).first(), phone);
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        const cast = page.locator(`${ROOT} details[data-bk-setup-extra="cast"]`);
        await press(page, cast.locator('summary'), phone);
        for (const name of Object.keys(people)) await press(page, cast.locator(`[data-cast-key="${name.toLowerCase()}.png"] .bk-cast-picker-option`), phone);
        await expect(cast.locator('.bk-cast-role-toggle').filter({ hasText: 'Main character' })).toHaveCount(2);
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        const [begun] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/boxes-and-kitties/begin'),
            press(page, page.locator(`${ROOT} .bk-begin`), phone),
        ]);
        const { campaignId } = await begun.json();
        expect(campaignId).toBeTruthy();
        await settled(page);
        await closeStageCard(page, phone);
        for (const name of Object.keys(people)) {
            await goToChoicesPage(page, phone);
            const leave = page.locator(`${ROOT} .bk-page--choices .bk-talk-leave:not([disabled])`);
            if (await leave.count()) {
                await goToChoice(page, leave.first(), phone);
                await follow(page, () => press(page, leave.first(), phone), campaignId);
                await settled(page);
                await goToChoicesPage(page, phone);
            }
            const talkTo = page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: `Talk to ${name}` });
            await goToChoice(page, talkTo, phone);
            await press(page, talkTo, phone);
            await settled(page);
            await goToChoicesPage(page, phone);
            await expect(page.locator(`${ROOT} .bk-actor-primary`)).toHaveAttribute('data-bk-role', /party|npc/);
            await expect(slot(page, 'primary')).toHaveAttribute('src', /\/cast\/c-[a-f0-9]{20}\/portrait/);
            await expect.poll(() => painted(page, slot(page, 'primary')), { message: `${name} is seen` }).toBeGreaterThan(0.15);
            await screenshot(page, info, `phone-stage-invited-${name.toLowerCase()}-${size}`);
        }
    });
}

test('Linux WebKit keeps both sprites when returning from a talk and fits the whole scene', async ({ app }, info) => {
    test.setTimeout(420000);
    let browser;
    try {
        const { page, id, sprites } = await begin(app, true, {
            openPage: async (app, options) => {
                const account = await openWebKitAccount(app, options);
                browser = account.browser;
                return account;
            },
            afterReload: async page => {
                await page.addStyleTag({ content: '* { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
                await applyIOSOnlyCss(page);
            },
        });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await readAll(page, id, true);
        await press(page, page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: 'Talk to Beau' }), true);
        await settled(page);
        await goToChoicesPage(page, true);
        await turnTo(page, true, 'You ask where I was');
        await rightPeople(page, await open(page), sprites, true);
        await screenshot(page, info, 'phone-stage-talk-open-webkit');
    } finally {
        await browser?.close();
    }
});
