/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { completeBuild, makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { LIVE_SETTINGS, PART_VALUES, build as readBuild, openingScene, scripted, stepOf } from './boxes-and-kitties-builder-e2e-fixture.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import {
    ROOT, chooseBest, contrastProblems, currentTurnNumber, goToSetupStep, layoutProblems, openAccount, openMode, openBuilderTab, press, screenshot, settle, useAccent, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { follow, phase, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { script } from './boxes-and-kitties-kamige-maker-model.js';

// 'Make from a character', by taps on a phone and by clicks on a desktop: from the card to a story that is written,
// checked and played on into its next scene, with a mocked model. Choosing the card asks the model nothing.

const PAGE = `${ROOT} .bk-card-story`;
const GALLERY = `${ROOT} .bk-scn-gallery`;
const BUILDER = `${ROOT} .bk-bld:not(.bk-card-story)`;

const ACCENTS = [['default', null], ['pale', 'rgba(110,231,183,1)'], ['dark', 'rgba(126,34,206,1)']];
const LABELS = ['h2', 'h3', '.bk-button', 'label', 'li', 'p'].map(part => `.bk-card-story ${part}`);

const CARDS = {
    'oriel.png': {
        name: 'Oriel',
        description: 'Oriel keeps the signal box at Fenmarket station and writes every arrival in a green daybook.',
        personality: 'Patient and dry.',
        scenario: 'The night train to Fenmarket is three hours late and the line has gone quiet.',
        first_mes: 'Oriel sets two cups on the signal desk and says the last train never arrived. *She does not look up from the daybook, and the lamp behind her has been burning since the afternoon before last.*',
        alternate_greetings: ['Oriel waves a lamp from the far platform.'],
        group_only_greetings: ['Everybody is on the platform already.'],
        system_prompt: 'Stay in character.',
        creator_notes: 'Best with a slow story.',
        tags: ['Cyberpunk'],
        extensions: { world: 'A book nobody has' },
        character_book: { name: 'Signals', entries: [{ keys: ['daybook'], content: 'The green daybook has one page cut out.', enabled: true }] },
    },
    'wren.png': { name: 'Wren', description: 'Wren sweeps the platform.' },
    'moss.png': { name: 'Moss', description: 'Moss sells tickets.' },
    'blank.png': { name: 'Blank Page' },
    'archive.png': {
        name: 'The Long Archive',
        description: 'A library that goes on for miles.',
        character_book: { name: 'Shelves', entries: Array.from({ length: 300 }, (_, n) => ({ keys: [`shelf ${n}`], content: `Shelf ${n} holds ${'letters, maps and pressed flowers from a town that moved away, '.repeat(12)}`, enabled: true })) },
    },
};

/** A model that writes the campaign made on the page. Its places, foes and finds are drawn from that build's own seed. */
function campaignModel() {
    let parts = PART_VALUES;
    const prompts = [];
    const answers = Object.fromEntries(Object.keys(PART_VALUES).map(part => [part, () => ({ value: parts[part], coverage: `Wrote the ${part}.`, questions: [], characterChecks: [] })]));
    const model = scripted({ answers });
    return {
        prompts,
        lays(build) {
            const [genre] = build.brief.genres;
            const own = Object.fromEntries(Object.entries(completeBuild({ genre, seed: build.seed }).parts).map(([part, record]) => [part, record.value]));
            const { puzzles, bible, opening, keepsakes } = PART_VALUES;
            parts = { ...own, premise: { ...own.premise, secondaryGenre: null, intensity: null }, puzzles, bible, opening, keepsakes };
        },
        async reply(body) {
            const step = stepOf(body);
            prompts.push(step.prompt);
            if (step.id && step.id !== 'sample-opening') return model.reply(body);
            // The first scene and every turn after it: long and untidy, as a real one is.
            const content = `${openingScene(step.prompt)}\n\n@narrate:   The lamps along the platform flicker, one after another... and somebody - you are nearly sure of it - calls your name from the dark beyond the last bench.  \n@say Oriel (pleased): You came back. I kept the last lamp burning for you.\n@narrate: ${'Rain comes in sideways over the rails and the timetable rattles in its frame. '.repeat(4)}\n`;
            return { id: 'bk-turn', object: 'chat.completion', model: 'mewmory-writer', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] };
        },
    };
}

const PORTRAITS = { 'oriel.png': 'miso-female', 'wren.png': 'taro-neutral', 'moss.png': 'nori-male', 'archive.png': 'miso-male' };
const portrait = name => fs.readFileSync(new URL(`../default/content/assistants/${name}/portrait.png`, import.meta.url));

async function openWithCards(app, phone, model) {
    app.provider.mode.reply = model.reply;
    const account = path.join(app.dataRoot, 'default-user');
    for (const folder of ['characters', 'groups']) fs.mkdirSync(path.join(account, folder), { recursive: true });
    for (const [file, card] of Object.entries(CARDS)) fs.writeFileSync(path.join(account, 'characters', file), makeCharacterPng(card, PORTRAITS[file] && portrait(PORTRAITS[file])));
    // Oriel has pictures of her own for the scenes, as many library characters do.
    fs.mkdirSync(path.join(account, 'characters', 'Oriel'), { recursive: true });
    for (const mood of ['neutral', 'joy']) fs.writeFileSync(path.join(account, 'characters', 'Oriel', `${mood}.png`), portrait(PORTRAITS['oriel.png']));
    fs.writeFileSync(path.join(account, 'groups', '1700000000000.json'), JSON.stringify({
        id: '1700000000000', name: 'The night shift', members: ['oriel.png', 'wren.png', 'moss.png'], disabled_members: [], chat_id: 'night-shift', chats: ['night-shift'],
    }));
    const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
    await expect.poll(() => page.evaluate(() => SillyTavern.getContext().characters.some(item => item.avatar === 'oriel.png'))).toBe(true);
    return page;
}

/** Saves Oriel's card again with other greetings, as an edit in a second tab does. */
const editOriel = (app, greetings) => fs.writeFileSync(
    path.join(app.dataRoot, 'default-user', 'characters', 'oriel.png'),
    makeCharacterPng({ ...CARDS['oriel.png'], alternate_greetings: greetings }, portrait(PORTRAITS['oriel.png'])),
);

const row = (page, words) => page.locator(`${PAGE} label.bk-accept`).filter({ hasText: words });
const pick = (page, name) => page.locator(`${PAGE} .bk-cast-picker-option`).filter({ hasText: name });

/** Waits until somebody with a picture stands on the stage and every picture there has loaded. */
const stageFilled = page => expect.poll(() => page.locator(`${ROOT} .bk-actor-slot:not([hidden])`).evaluateAll(slots => {
    const loaded = image => Boolean(image?.complete && image.naturalWidth > 0);
    // The spare place beside a lone figure is left out by the stylesheet, not by [hidden].
    const shown = slots.filter(slot => slot.getClientRects().length > 0 && Number(window.getComputedStyle(slot).opacity) > 0);
    // The Persona without art stands as an initials badge, which has no picture to load.
    const pictures = shown.filter(slot => !slot.dataset.bkInitials);
    return pictures.length > 0 && pictures.every(slot => loaded(slot.querySelector('img')));
}), 'somebody stands on the stage, with a picture that has loaded').toBe(true);

/** Turns the story's pages until these words are on the open one. */
async function turnToWords(page, words, phone) {
    const open = page.locator(`${ROOT} .bk-story-pager [data-bk-active='true']`).filter({ hasText: words });
    for (let turned = 0; turned < 12 && !await open.count(); turned++) {
        await press(page, page.locator(`${ROOT} .bk-story-pager .bk-pager-next`), phone);
        await settle(page);
    }
    await expect(open.first()).toBeVisible();
}

async function check(page, info, name) {
    await settle(page);
    await expect.poll(() => page.locator(PAGE).evaluate(node => [...node.querySelectorAll('img')].filter(image => {
        const { top, bottom, height } = image.getBoundingClientRect();
        return height && bottom > 0 && top < window.innerHeight && !image.complete;
    }).length), 'the portraits on screen have loaded').toBe(0);
    await screenshot(page, info, name);
    expect(await layoutProblems(page)).toEqual([]);
    const small = await page.locator(PAGE).evaluate(node => [...node.querySelectorAll('button, select, input[type=search], label')]
        .filter(item => item.getClientRects().length && item.getBoundingClientRect().height < 43.5).map(item => item.textContent || item.className));
    expect(small, 'every control is as tall as a finger').toEqual([]);
}

/** Presses 'Make the build', holds the answer to see that nothing else can be pressed, and gives back the build. */
async function makeBuild(page, phone) {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/builds/from-card', async route => {
        await held;
        await route.continue();
    });
    const answer = page.waitForResponse(response => response.url().endsWith('/builds/from-card'));
    await press(page, page.locator(`${PAGE} .bk-card-story-make`), phone);
    await expect(page.locator(`${PAGE} .bk-bld-back`), 'nobody leaves while the build is made').toBeDisabled();
    await expect(page.locator(`${PAGE} .bk-card-story-make`)).toBeDisabled();
    release();
    const response = await answer;
    expect(response.status()).toBe(201);
    await page.unroute('**/builds/from-card');
    await expect(page.locator(`${BUILDER} .bk-bld-source`)).toContainText('Made from Oriel');
    return (await response.json()).build;
}

/** The parts a kamige has no use for when nothing on its Brief asks for them, so a run leaves them empty. */
const UNUSED = ['ally', 'bestiary', 'calamities', 'encounters', 'script'];

/** Writes the whole build from the bar, checks it from Fine-tuning, and presses Play. */
async function writeCheckPlay(page, info, phone, id, name, { invited, unused = [] }) {
    const primary = page.locator(`${BUILDER} .bk-bld-primary`);
    await expect(primary).toHaveAttribute('data-bk-mode', /^(?:questions|write)$/, { timeout: 30000 });
    if (await primary.getAttribute('data-bk-mode') === 'questions') {
        await press(page, primary, phone);
        await expect(primary).toHaveAttribute('data-bk-mode', 'write', { timeout: 60000 });
    }
    await press(page, primary, phone);
    await expect(primary).toHaveAttribute('data-bk-mode', 'play', { timeout: 180000 });
    expect(Object.entries((await readBuild(page, id)).parts).filter(([, part]) => part.status === 'empty').map(([part]) => part).sort()).toEqual(unused);
    await settle(page);
    await screenshot(page, info, `card-story-${name}-written`);

    await openBuilderTab(page, 'brief', phone);
    const check = page.locator(`${BUILDER} .bk-bld-review`);
    if (!await check.isVisible()) await press(page, page.locator(`${BUILDER} [data-bk-bld-fine] summary`).first(), phone);
    await press(page, check, phone);
    await expect(page.locator(`${BUILDER} .bk-bld-findings`)).toContainText('What the check found', { timeout: 60000 });
    await press(page, page.locator(`${BUILDER} .bk-bld-findings-close`), phone);

    await press(page, primary, phone);
    const step = page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step='gm']`);
    await expect(step).toHaveAttribute('aria-current', 'step', { timeout: 60000 });
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Pip');
    await goToSetupStep(page, 'terms', phone);
    await expect(page.locator(`${ROOT} .bk-terms`)).toContainText(`Invited library cast: ${invited} characters (${invited} main from turn 1, 0 guests`);
    await press(page, page.locator('#bk-setup-accept'), phone);
    await press(page, page.locator(`${ROOT} .bk-begin`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
}

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    test(`a character becomes a campaign build from the Mine tab on ${size}`, async ({ app }, info) => {
        test.setTimeout(480000);
        const model = campaignModel();
        const page = await openWithCards(app, phone, model);
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${GALLERY} [data-bk-scn-tab='mine']`), phone);
        const entry = page.locator(`${GALLERY} .bk-scn-from-card`);
        await expect(entry).toHaveText('Make from a character');
        await settle(page);
        await screenshot(page, info, `card-story-mine-${size}`);
        // The buttons that were there before keep their place and size. 'Before' is the toolbar without the new
        // button and without the class its style rule finds the one above it by.
        const toolbar = page.locator(`${GALLERY} .bk-scn-toolbar`);
        const places = () => toolbar.evaluate(bar => [...bar.querySelectorAll('.bk-button:not(.bk-scn-from-card)')].map(node => {
            const { left, top, width, height } = node.getBoundingClientRect();
            return [left, top, width, height].map(Math.round);
        }));
        const now = await places();
        await toolbar.evaluate(bar => {
            const [own, build] = ['.bk-scn-from-card', '.bk-scn-build'].map(part => bar.querySelector(part));
            window.cardStoryButton = { own, build };
            own.remove();
            build.classList.remove('bk-scn-build');
        });
        await settle(page);
        const moved = { now, before: await places() };
        await screenshot(page, info, `card-story-mine-before-${size}`);
        await toolbar.evaluate(bar => {
            const { own, build } = window.cardStoryButton;
            bar.append(own);
            build.classList.add('bk-scn-build');
        });
        expect(moved.now).toHaveLength(3);
        expect(moved.now).toEqual(moved.before);

        await press(page, entry, phone);
        await expect(pick(page, 'Oriel')).toBeVisible();
        await check(page, info, `card-story-list-${size}`);

        await press(page, pick(page, 'Blank Page'), phone);
        await expect(page.locator(`${PAGE} [role=status]`).first()).toHaveText('This card has too little written to build from.');
        await check(page, info, `card-story-refused-${size}`);

        await press(page, pick(page, 'The Long Archive'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-brings`)).toContainText('This lorebook is large:');
        await check(page, info, `card-story-large-lorebook-${size}`);
        await press(page, page.locator(`${PAGE} .bk-bld-back`), phone);

        await page.locator(`${PAGE} input[type=search]`).fill('ori');
        await expect(pick(page, 'Wren')).toHaveCount(0);
        await press(page, pick(page, 'Oriel'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-unused li`)).toHaveText(['System prompt', 'Creator notes']);
        await expect(page.locator(`${PAGE} .bk-card-story-brings`)).toContainText('The linked lorebook "A book nobody has" is not in your account');
        await expect(row(page, 'Everybody is on the platform already.')).toHaveCount(0);
        await check(page, info, `card-story-sheet-${size}`);

        // An opening is chosen, and somebody is looked for before the answer is back. The choice is kept, and the
        // build can be made as soon as the answer lands.
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await page.route('**/builds/card-source?*', async route => {
            await held;
            await route.continue();
        });
        await press(page, row(page, 'Oriel waves a lamp from the far platform.'), phone);
        await press(page, page.locator(`${PAGE} .bk-card-story-add`), phone);
        await expect(pick(page, 'Wren')).toBeVisible();
        await press(page, page.locator(`${PAGE} .bk-bld-back`), phone);
        await expect(row(page, 'Oriel waves a lamp from the far platform.').locator('input')).toBeChecked();
        release();
        await expect(page.locator(`${PAGE} .bk-card-story-make`)).toBeEnabled();
        await page.unroute('**/builds/card-source?*');

        // A whole group comes along, which brings the greeting written for several characters into the list.
        await press(page, page.locator(`${PAGE} .bk-card-story-add`), phone);
        await page.locator(`${PAGE} select`).selectOption({ label: 'The night shift' });
        await expect(page.locator(`${PAGE} .bk-card-story-other`)).toHaveCount(2);
        await press(page, row(page, 'Everybody is on the platform already.'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-make`)).toBeEnabled();
        await press(page, page.locator(`${PAGE} .bk-card-story-other`).filter({ hasText: 'Moss' }).locator('button'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-other`)).toHaveCount(1);

        // The card cannot be read while the last guest leaves, or while the character becomes the world only.
        // The guest, the role and the greeting for several all come back together.
        const make = page.locator(`${PAGE} .bk-card-story-make`);
        await page.route('**/builds/card-source?*', route => route.fulfill({ status: 500, json: { error: 'internal', message: 'The card could not be read just now.' } }));
        for (const target of [page.locator(`${PAGE} .bk-card-story-other button`), row(page, 'The world only')]) {
            await press(page, target, phone);
            await expect(page.locator(`${PAGE} .bk-bld-bar-note`)).toHaveText('The card could not be read just now.');
            await expect(page.locator(`${PAGE} .bk-card-story-other`)).toHaveCount(1);
            await expect(row(page, 'A main character beside you').locator('input')).toBeChecked();
            await expect(row(page, 'Everybody is on the platform already.').locator('input')).toBeChecked();
            await expect(make).toBeEnabled();
            await press(page, row(page, 'Everybody is on the platform already.'), phone);
        }
        await page.unroute('**/builds/card-source?*');

        // The card is edited in another tab while the sheet is open. A greeting that moved is followed.
        const waves = 'Oriel waves a lamp from the far platform.';
        await press(page, row(page, waves), phone);
        await expect(make).toBeEnabled();
        editOriel(app, ['A bell rings twice.', waves]);
        await press(page, row(page, 'Inside the card'), phone);
        await expect(row(page, 'A bell rings twice.')).toBeVisible();
        await expect(row(page, waves).locator('input')).toBeChecked();
        await expect(page.locator(`${PAGE} .bk-card-story-brings`)).toContainText('left out while writing');
        // One whose words changed is asked for again, and nothing takes its place.
        editOriel(app, ['A bell rings twice.', 'Oriel waves a lantern instead.']);
        await press(page, make, phone);
        await expect(page.locator(`${PAGE} .bk-bld-bar-note`)).toHaveText('That opening was changed on the card, or taken off it. Choose an opening again.');
        await expect(row(page, 'Oriel waves a lantern instead.')).toBeVisible();
        await expect(page.locator(`${PAGE} [name="bk-card-opening"]:checked`)).toHaveCount(0);
        await expect(make).toBeDisabled();
        await check(page, info, `card-story-changed-${size}`);
        await press(page, row(page, 'Everybody is on the platform already.'), phone);
        await expect(make).toBeEnabled();
        await check(page, info, `card-story-several-${size}`);

        const build = await makeBuild(page, phone);
        expect(build.setup.source).toMatchObject({ card: 'oriel.png', opening: 'group-1', embedded: false, role: 'character' });
        await settle(page);
        await screenshot(page, info, `card-story-brief-${size}`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(model.prompts, 'choosing a card asks the model nothing').toEqual([]);

        model.lays(await readBuild(page, build.id));
        await writeCheckPlay(page, info, phone, build.id, `campaign-${size}`, { invited: 2 });
        const premise = model.prompts.find(prompt => prompt.includes('Boxes & Kitties campaign build: premise.'));
        for (const words of ['three hours late', 'Everybody is on the platform already.', 'Wren sweeps the platform.']) expect(premise).toContain(words);

        // The first scene, and a choice into the next.
        await waitForChoices(page);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toContainText('Oriel');
        await settle(page);
        await screenshot(page, info, `card-story-campaign-table-${size}`);
        // Her own line brings her onto the stage, with her own picture.
        await turnToWords(page, 'You came back', phone);
        await expect(page.locator(`${ROOT} .bk-actor-slot[data-bk-speaking='true']`)).toHaveAttribute('data-bk-role', /party|npc/);
        await stageFilled(page);
        await screenshot(page, info, `card-story-campaign-oriel-${size}`);
        const turn = await currentTurnNumber(page);
        await chooseBest(page, phone);
        await expect.poll(() => currentTurnNumber(page), { timeout: 60000 }).toBeGreaterThan(turn);
        await waitForChoices(page);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `card-story-campaign-next-${size}`);
    });

    test(`a character becomes a kamige build from the character library on ${size}`, async ({ app }, info) => {
        test.setTimeout(480000);
        const model = script();
        const page = await openWithCards(app, phone, model);
        // The character's own page in the library, and the 'More' menu on it.
        await page.evaluate(async () => {
            const context = SillyTavern.getContext();
            await context.selectCharacterById(context.characters.findIndex(item => item.avatar === 'oriel.png'));
            window.NeconyanShell.openTab('characters', 'characters');
        });
        // The app asks about the lorebook inside the card first, as it does for every character that has one.
        const lorebook = page.locator('dialog.popup[open]').filter({ hasText: 'embedded World/Lorebook' });
        await lorebook.getByText('No', { exact: true }).click();
        await expect(lorebook).toHaveCount(0);
        await page.getByRole('button', { name: 'Edit Oriel', exact: true }).click();
        const menu = page.locator('#char-management-dropdown');
        await menu.scrollIntoViewIfNeeded();
        await expect(menu.locator('option', { hasText: 'Make a campaign from this character' })).toHaveCount(1);
        await settle(page);
        await screenshot(page, info, `card-story-library-${size}`);
        await menu.selectOption({ label: 'Make a kamige from this character' });

        // The card is chosen already, so its sheet is the first thing on screen.
        await expect(page.locator(`${PAGE} .bk-card-story-who`)).toContainText('Oriel', { timeout: 30000 });
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-kind', 'kamige');
        await press(page, row(page, 'Someone to bond with'), phone);

        await press(page, page.locator(`${PAGE} .bk-card-story-add`), phone);
        await page.locator(`${PAGE} select`).selectOption({ label: 'The night shift' });
        await expect(page.locator(`${PAGE} .bk-card-story-other`)).toHaveText([/Wren/, /Moss/]);
        await expect(page.locator(PAGE)).toContainText('Large cast (3 invited characters)');
        await expect(page.locator(`${PAGE} .bk-card-story-add`), 'there is always room for one more').toBeVisible();
        await check(page, info, `card-story-kamige-${size}`);
        for (const [name, rgba] of ACCENTS) {
            if (rgba) await useAccent(page, rgba);
            await settleCssTransitions(page);
            await screenshot(page, info, `card-story-accent-${name}-${size}`);
            expect(await contrastProblems(page, { text: LABELS }), `${name} accent`).toEqual([]);
        }

        const build = await makeBuild(page, phone);
        expect(build.kind).toBe('kamige');
        expect(build.brief.kamige.bonded).toHaveLength(1);
        await settle(page);
        await screenshot(page, info, `card-story-kamige-brief-${size}`);
        expect(await page.evaluate(() => document.querySelectorAll('.bk-card-story').length)).toBe(0);
        expect(model.seen, 'choosing a card asks the model nothing').toEqual([]);

        // Written, checked and played to the end of the first chapter, one press after another.
        await writeCheckPlay(page, info, phone, build.id, `kamige-${size}`, { invited: 3, unused: UNUSED });
        await settled(page);
        await settle(page);
        await stageFilled(page);
        await screenshot(page, info, `card-story-kamige-table-${size}`);
        for (let turn = 0; turn < 40 && await phase(page) !== 'awaiting-advance'; turn++) {
            await follow(page, () => playOne(page, phone, turn));
            await settled(page);
            if (turn === 0) await screenshot(page, info, `card-story-kamige-next-${size}`);
        }
        expect(await phase(page), 'the first chapter is played through').toBe('awaiting-advance');
        await settle(page);
        await screenshot(page, info, `card-story-kamige-chapter-${size}`);
        expect(await layoutProblems(page)).toEqual([]);
    });
}
