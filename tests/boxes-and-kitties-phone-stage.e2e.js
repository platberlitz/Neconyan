/* global document, getComputedStyle, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { PNG } from 'pngjs';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { invitedPerson } from '../src/boxes-and-kitties/builder/kamige-cast.js';
import { write as writeCard } from '../src/character-card-parser.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { PART_VALUES, openBuild, openTab } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, goToChoicesPage, goToSetupStep, openAccount, openWebKitAccount, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { closeStageCard, follow, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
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
const GUEST = invitedPerson({ key: 'alhaitham.png', name: 'Alhaitham', role: 'starter' }).id;
const TOLD = 'The rain came down the hill in long grey ropes, and the lamp over the shop door swung until its chain sang. Nobody spoke. *The clock had stopped at ten past nine. Nobody had wound it since Rumia left, and nobody would say so.* Behind the counter the kettle ticked as it cooled; somewhere above, a board gave under a careful foot, waited, and gave again.';
const SAID = '"You ask where I was when the lamp went out, and I will tell you, though the answer is of no use to you. I was reading. I had reached the forty-first page of a ledger that nobody else in this village has opened in a decade. When a man stands in a doorway with wet boots and says he has been indoors all night, I do not need a second witness. It closes the case."';
STORY.parts.scenes.value.scenes[0].present.push(GUEST);
STORY.parts.script.value.scenes['the-bus-does-not-wait'].lines.splice(3, 0,
    { tag: 'narrate', text: TOLD },
    { tag: 'say', speaker: GUEST, expression: 'thinking', text: SAID },
    { tag: 'say', speaker: 'kit-arkwright', expression: 'neutral', text: '*Kit folds his arms.* "He was asleep on it."' },
    { tag: 'say', speaker: GUEST, expression: 'neutral', text: 'Both can be true.' });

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
async function begin(app, phone, { openPage = openAccount, afterReload } = {}) {
    const folder = path.join(app.dataRoot, 'default-user');
    fs.mkdirSync(path.join(folder, 'User Avatars'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'User Avatars', PERSONA), makeCharacterPng({ name: 'Kris' }));
    const { page } = await openPage(app, { phone, configureSettings: ({ power_user: saved }) => {
        saved.personas = { ...saved.personas, [PERSONA]: 'Kris' };
        saved.persona_descriptions = { ...saved.persona_descriptions, [PERSONA]: { description: 'Kris is a detective.', title: '', position: 0 } };
    } });
    fs.writeFileSync(path.join(folder, 'characters', 'alhaitham.png'), card('Alhaitham', [150, 60, 190]));
    const { build } = await send(page, 'POST', '/builds', { kind: 'kamige', title: 'Wrong Turn' });
    const cast = await send(page, 'POST', '/cast-selections', {});
    const picked = await send(page, 'PUT', `/cast-selections/${cast.id}`, { op: 'add', items: [{ key: 'alhaitham.png', role: 'starter' }] });
    const kamige = { ...build.brief.kamige, ...STORY.brief.kamige };
    const set = await send(page, 'PUT', `/builds/${build.id}`, { revision: build.revision, brief: { ...build.brief, kamige }, setup: { ...build.setup, castSelection: { id: picked.id, revision: picked.revision, manifestHash: picked.manifestHash } } });
    const parts = { ...Object.fromEntries(Object.entries(STORY.parts).map(([part, { value }]) => [part, value])), ...REST };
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
    const member = [...state.party.active, ...state.party.reserve].find(person => person.name === 'Alhaitham').id;
    const sprites = {};
    for (const [who, slot, colour] of [['Kris', 'pc:neutral', '#207040'], ['Beau', 'gm:neutral', '#d08020'], ['Alhaitham', `party:${member}`, '#106080'], ['Alhaitham', `party:${member}:thinking`, '#1070a0']]) {
        const made = await send(page, 'POST', `/campaigns/${id}/assets/upload`, { kind: 'sprite', slot, label: slot, mime: 'image/png', data: await figure(page, colour), cutout: false });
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

const slot = (page, which) => page.locator(`${ROOT} .bk-actor-${which} img`);
const crest = page => page.locator(`${ROOT} .bk-stage-crest`);
const pager = (page, way) => page.locator(`${ROOT} .bk-story-pager .bk-pager-${way}`);

/** The page on screen: who speaks, every word of it, and how far it runs past its box. */
const open = page => page.evaluate(() => {
    const node = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
    const bubble = node.querySelector('.bk-aside-box .bk-bubble, .bk-page-inner > .bk-bubble');
    const box = node.querySelector('.bk-aside-box');
    return {
        kind: node.dataset.bkPageKind,
        who: bubble?.querySelector('.bk-bubble-head')?.textContent ?? '',
        text: bubble?.querySelector('.bk-bubble-text')?.textContent ?? '',
        over: Math.max(node.scrollHeight - node.clientHeight, box ? box.scrollHeight - box.clientHeight : 0),
        cut: bubble ? Math.max(0, bubble.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom) : 0,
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
async function rightPeople(page, { who, kind }, sprites, phone) {
    const speaker = ['Alhaitham', 'Kit', 'Bryony'].find(name => who.startsWith(name)) ?? 'Beau';
    const note = `${kind} page of ${who || 'the narrator'}`;
    const own = who => new RegExp(sprites[who].join('|'));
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

async function toFirst(page, phone) {
    while (!await pager(page, 'prev').isDisabled()) await press(page, pager(page, 'prev'), phone);
    await settle(page);
}

const letters = text => text.replace(/[^\p{L}\p{N}]/gu, '');

/** Reads the open turn from its first page to its last. Nothing may scroll, and every word comes once, in order. */
async function readAll(page, id, phone, check = async () => {}) {
    await toFirst(page, phone);
    let read = '';
    for (;;) {
        await settle(page);
        const now = await open(page);
        await check(now);
        if (now.kind === 'choices') break;
        if (phone) expect({ over: now.over <= 1, cut: now.cut <= 1 }, `${now.who}: ${now.text}`).toEqual({ over: true, cut: true });
        if (now.text.includes('He was asleep on it.')) {
            expect(now.text).toContain('Kit folds his arms. "He was asleep on it."');
            expect(now.text).not.toContain('‘Kit');
        } else {
            expect(now.text).not.toMatch(/\*|["“”]/);
        }
        read += now.text;
        await press(page, pager(page, 'next'), phone);
        await expect.poll(async () => (await open(page)).text).not.toBe(now.text);
    }
    const told = await page.evaluate(async id => {
        const { beatsForTurn, beatsForOpening } = await import('/scripts/boxes-and-kitties/shared/beats.js');
        const { latestTurn } = await import('/scripts/boxes-and-kitties/views/story-pages.js');
        const view = await (await fetch(`/api/boxes-and-kitties/campaigns/${id}`)).json();
        const turn = latestTurn(view);
        return (turn ? beatsForTurn(turn, view) : beatsForOpening(view)).map(beat => beat.text).join(' ');
    }, id);
    expect(letters(read)).toBe(letters(told));
}

/** Turns to the first page of the person's line that holds `words`. */
async function turnTo(page, phone, words) {
    await toFirst(page, phone);
    while (!(await open(page)).text.includes(words)) {
        await press(page, pager(page, 'next'), phone);
        await settle(page);
    }
}

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    test(`everyone stands on the stage under his own name, and the whole scene can be read, on ${size}`, async ({ app }, info) => {
        test.setTimeout(420000);
        const { page, id, sprites } = await begin(app, phone);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await readAll(page, id, phone, now => rightPeople(page, now, sprites, phone));
        await turnTo(page, phone, 'You ask where I was');
        await screenshot(page, info, `phone-stage-speaker-${size}`);

        // A talk left open belongs to its own page: turning back shows the people of the pages turned to.
        await goToChoicesPage(page, phone);
        await press(page, page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: 'Talk to Beau' }), phone);
        await settled(page);
        await goToChoicesPage(page, phone);
        await turnTo(page, phone, 'You ask where I was');
        await rightPeople(page, await open(page), sprites, phone);
        await screenshot(page, info, `phone-stage-talk-open-${size}`);
        await goToChoicesPage(page, phone);
        await expect(slot(page, 'primary')).toHaveAttribute('src', new RegExp(sprites.Beau[0]));

        if (phone) {
            // The place is kept when the phone is turned over and back, and when the reader comes back later.
            await turnTo(page, phone, 'It closes the case');
            const { text } = await open(page);
            await page.setViewportSize({ width: 852, height: 393 });
            await expect.poll(async () => (await open(page)).text).toContain(text.replace(/[‘’]/g, '').trim().slice(0, 12));
            await page.setViewportSize({ width: 393, height: 852 });
            await expect.poll(async () => (await open(page)).text).toBe(text);
            await comeBack(page, phone);
            expect((await open(page)).text).toBe(text);

            await page.setViewportSize({ width: 360, height: 640 });
            await readAll(page, id, phone);
            await page.evaluate(() => {
                document.querySelector('#bk-root').style.setProperty('--bk-narration-size', '1.0625rem');
                document.documentElement.style.fontSize = '20px';
            });
            await readAll(page, id, phone);
            await screenshot(page, info, 'phone-stage-small-large-text');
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
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await settled(page);
        await closeStageCard(page, phone);
        for (const name of Object.keys(people)) {
            await goToChoicesPage(page, phone);
            const leave = page.locator(`${ROOT} .bk-page--choices .bk-talk-leave:not([disabled])`);
            if (await leave.count()) {
                while (!await leave.evaluate(node => node.closest('.bk-page').dataset.bkActive === 'true')) {
                    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
                    await expect(next).toBeEnabled();
                    await press(page, next, phone);
                }
                await follow(page, () => press(page, leave.first(), phone));
                await settled(page);
                await goToChoicesPage(page, phone);
            }
            await press(page, page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: `Talk to ${name}` }), phone);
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
