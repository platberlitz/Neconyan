/* global document, getComputedStyle, window */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
const ALHAITHAM = { key: 'alhaitham.png', name: 'Alhaitham', role: 'starter' };
const TAMSIN = { key: 'tamsin.png', name: 'Tamsin Duarte', role: 'starter' };
const OREN = { key: 'oren.png', name: 'Oren Kovacs', role: 'starter' };
const TOLD = 'The rain came down the hill in long grey ropes, and the lamp over the shop door swung until its chain sang. Nobody spoke. *The clock had stopped at ten past nine. Nobody had wound it since Rumia left, and nobody would say so.* Behind the counter the kettle ticked as it cooled; somewhere above, a board gave under a careful foot, waited, and gave again.';
const SAID = '"You ask where I was when the lamp went out, and I will tell you, though the answer is of no use to you. I was reading. I had reached the forty-first page of a ledger that nobody else in this village has opened in a decade. When a man stands in a doorway with wet boots and says he has been indoors all night, I do not need a second witness. It closes the case."';

function storyParts([lead, other]) {
    const parts = structuredClone(Object.fromEntries(Object.entries(STORY.parts).map(([part, { value }]) => [part, value])));
    const speaker = invitedPerson(lead).id;
    parts.scenes.scenes[0].present.push(speaker);
    parts.script.scenes['the-bus-does-not-wait'].lines.splice(3, 0,
        { tag: 'narrate', text: TOLD },
        { tag: 'say', speaker, expression: 'thinking', text: SAID },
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
    for (const [who, slot, colour, portrait] of [[persona, 'pc:neutral', '#207040', artwork.persona], ['Beau', 'gm:neutral', '#d08020'], [speaker, `party:${member}`, '#106080', artwork.speaker], [speaker, `party:${member}:thinking`, '#1070a0']]) {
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

const slot = (page, which) => page.locator(`${ROOT} .bk-actor-${which} img`);
const crest = page => page.locator(`${ROOT} .bk-stage-crest`);
const pager = (page, way) => page.locator(`${ROOT} .bk-story-pager .bk-pager-${way}`);

/** The page on screen: who speaks, every word of it, and how far it runs past its box. */
const open = page => page.evaluate(() => {
    const node = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
    const bubble = node.querySelector('.bk-aside-box .bk-bubble, .bk-page-inner > .bk-bubble');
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
        who: bubble?.querySelector('.bk-bubble-head')?.textContent ?? '',
        hasPortrait: Boolean(bubble?.querySelector('.bk-bubble-media')),
        text: bubble?.querySelector('.bk-bubble-text')?.textContent ?? '',
        over: Math.max(node.scrollHeight - node.clientHeight, box ? box.scrollHeight - box.clientHeight : 0),
        cut: bubble ? Math.max(0, bubble.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom) : 0,
        oneRow: Math.max(...buttonCentres) - Math.min(...buttonCentres) < 4,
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
        const cast = page.locator(`${ROOT} .bk-stage-cast`);
        await expect(cast.getByText('Bryony Sallow', { exact: true })).toBeVisible();
        await expect(cast.getByText('Kit Arkwright', { exact: true })).toBeVisible();
        await expect(cast).not.toContainText('Dr Orrin Peake');
        await expect(slot(page, 'primary')).toHaveAttribute('src', own('Alhaitham'));
        await expect(page.locator(`${ROOT} .bk-actor-primary`)).toHaveAttribute('data-bk-speaking', 'false');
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
        if (now.tag === 'narrate') expect({ who: now.who, hasPortrait: now.hasPortrait }).toEqual({ who: '', hasPortrait: false });
        if (phone) expect({ over: now.over <= 1, cut: now.cut <= 1, oneRow: now.oneRow }, `${now.who}: ${now.text}`).toEqual({ over: true, cut: true, oneRow: true });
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

// The last commit without the phone stage change. Keep the campaign and the rest of
// the app identical, and serve these original stage assets for the baseline shot.
const STAGE_BASELINE = '8a21613a8c3cfbd3d7fb355aeb1058f6c05d9718';
const stageAsset = /^\/(?:scripts\/boxes-and-kitties\/[^/].*\.js|css\/neconyan-boxes-and-kitties[^/]*\.css)$/;

function originalStage(info) {
    const cwd = fileURLToPath(new URL('..', import.meta.url));
    const git = (args, opts = {}) => execFileSync('git', args, { cwd, ...opts });
    try {
        git(['cat-file', '-e', `${STAGE_BASELINE}^{commit}`], { stdio: 'ignore' });
    } catch {
        git(['fetch', '--no-tags', '--depth=1', 'origin', STAGE_BASELINE]);
    }
    const styles = git(['ls-tree', '-r', '--name-only', STAGE_BASELINE, 'public/css'], { encoding: 'utf8' })
        .split('\n').filter(file => stageAsset.test(file.slice('public'.length)));
    const directory = info.outputPath('original-stage');
    fs.mkdirSync(directory, { recursive: true });
    const archive = git(['archive', STAGE_BASELINE, 'public/scripts/boxes-and-kitties', ...styles], { maxBuffer: 8 * 1024 * 1024 });
    execFileSync('tar', ['-xf', '-', '-C', directory], { input: archive });
    return route => {
        const pathname = new URL(route.request().url()).pathname;
        const file = path.join(directory, 'public', pathname);
        if (!fs.existsSync(file)) return route.abort();
        return route.fulfill({ path: file });
    };
}

test('desktop stage keeps Tamsin and Viktor at their original sizes with no Talk open', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page, sprites } = await begin(app, false, {
        cast: [TAMSIN, OREN],
        persona: 'Viktor',
        artwork: { speaker: './fixtures/bk-stage/tamsin-duarte-neutral.webp', persona: './fixtures/bk-stage/viktor-novak-neutral.webp' },
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(page.viewportSize()).toEqual({ width: 1280, height: 900 });
    const evidence = info.outputPath('desktop-stage-proof');
    fs.mkdirSync(evidence, { recursive: true });
    async function capture(label) {
        await turnTo(page, false, 'Both can be true.');
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', 'classic-adv');
        await expect(page.locator(`${ROOT} .bk-talk-lines`)).toHaveCount(0);
        const { who, text, kind } = await open(page);
        const words = text.trim().replace(/^['‘“"]|['’”"]$/g, '');
        expect(who).toContain(TAMSIN.name);
        const speaker = await page.locator(`${ROOT} .bk-page[data-bk-active="true"] .bk-bubble-name`).textContent();
        expect(speaker).toBe(TAMSIN.name);
        expect(words).toBe('Both can be true.');
        const boxes = {};
        for (const [which, name] of [['primary', TAMSIN.name], ['secondary', 'Viktor']]) {
            const image = slot(page, which);
            await expect(image).toHaveAttribute('src', new RegExp(sprites[name][0]));
            await expect(image.locator('..')).toHaveAttribute('data-bk-fit', 'head');
            await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
            const box = await image.boundingBox();
            expect(box, name).not.toBeNull();
            boxes[name] = box;
        }
        await page.screenshot({ path: path.join(evidence, `${label}.png`), animations: 'disabled', scale: 'css' });
        return { speaker, text: words, kind, boxes };
    }
    const after = await capture('after');
    const serveOriginal = originalStage(info);
    const originalUrl = url => stageAsset.test(url.pathname);
    await page.route(originalUrl, serveOriginal);
    let before;
    try {
        await comeBack(page, false);
        before = await capture('before');
    } finally {
        await page.unroute(originalUrl, serveOriginal);
    }
    fs.writeFileSync(path.join(evidence, 'measurements.json'), JSON.stringify({ baseline: STAGE_BASELINE, viewport: page.viewportSize(), before, after }, null, 2));
    expect({ speaker: after.speaker, text: after.text, kind: after.kind }).toEqual({ speaker: before.speaker, text: before.text, kind: before.kind });
    for (const [name, baseline] of Object.entries(before.boxes)) {
        for (const [edge, value] of Object.entries(baseline)) {
            expect(Math.abs(after.boxes[name][edge] - value), `${name} ${edge}: ${value}px before, ${after.boxes[name][edge]}px after`).toBeLessThanOrEqual(1);
        }
    }
});

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    test(`everyone stands on the stage under his own name, and the whole scene can be read, on ${size}`, async ({ app }, info) => {
        test.setTimeout(420000);
        const { page, id, sprites } = await begin(app, phone);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await readAll(page, id, phone, now => rightPeople(page, now, sprites, phone));
        await turnTo(page, phone, 'The rain came down');
        await screenshot(page, info, `phone-stage-narration-cast-${size}`);
        await turnTo(page, phone, 'You ask where I was');
        await screenshot(page, info, `phone-stage-speaker-${size}`);

        // A talk left open belongs to its own page: turning back shows the people of the pages turned to.
        await goToChoicesPage(page, phone);
        await press(page, page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: 'Talk to Beau' }), phone);
        await settled(page);
        await goToChoicesPage(page, phone);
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
            await expect.poll(async () => (await open(page)).text).toContain(text.replace(/[‘’]/g, '').trim().slice(0, 12));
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
                        return control.height > 0 && control.bottom <= innerHeight + 1;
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
