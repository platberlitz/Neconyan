import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild, putBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { LIVE_SETTINGS, PART_VALUES, openBuild, openTab, openingScene } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, layoutProblems, openAccount, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { createCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { castGuestIdForAvatar } from '../src/boxes-and-kitties/cast-library.js';
import { GM_SOURCE_SCHEMA, gmDir, writeGmPack } from '../src/boxes-and-kitties/gms.js';
import { openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

// A kamige written by a model in the Maker (milestone V11): its models, the questions, the progress,
// Stop and Carry on across a closed page, a late change, a lock, versions, the sample scene,
// polishing suggestions, the check, human failure notices and launching Play.

const BUILDER = `${ROOT} .bk-bld`;
const PANEL = `${BUILDER} .bk-bld-panel`;
const GALLERY = `${ROOT} .bk-scn-gallery`;
const VIDEOS = process.env.NECONYAN_BK_SCREENS_DIR;
const TOLD = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8'))).parts;
const EXTRA = {
    puzzles: ['The Shut Pantry', 'The Stopped Clock'].map(title => ({
        title, goal: 'Find out why it was shut before supper.', holder: null, skill: 'Read the marks on the door with care.', costly: 'Force the lock and spoil what is inside.',
    })),
    opening: { direction: 'Start at the locked dining hall door as rain lashes the leaded panes and twelve places gleam by candlelight.', pinned: null },
    keepsakes: [{ owner: 'player', name: 'Tarnished dining key', about: 'A heavy iron key left beneath your napkin.' }],
    ally: { ...PART_VALUES.ally, name: 'Ada Vane', role: 'Housekeeper', about: 'Knows every latch, cellar door and back stair in the hall.' },
    bible: [{ title: 'The Supper Pact', kind: 'rule', keys: ['supper', 'pact', 'twelve'], text: 'Twelve guests sit at nine; nobody leaves before the clock strikes midnight.' }],
};
const TAGS = ['honest', 'teasing', 'protective', 'blunt', 'playful', 'gentle', 'patient', 'bold'];
const SCENE_TITLES = [
    'The Locked Dining Hall',
    'Footsteps on the Back Stair',
    'The Stopped Mantel Clock',
    'Lanterns in the Pantry',
    'Candlelight by the Cellar Door',
    'Twelve Places at Nine',
    'The Missing Logbook Page',
    'Rain Against the Gallery',
    'A Quiet Word in the Parlour',
    'The Bell Before Midnight',
    'Ashes on the Hearthstone',
    'The House Before Dawn',
    'Two Sets of Wet Boots', 'The Cook Counts Again', 'A Letter Under the Tray', 'Someone Else’s Umbrella',
    'The Portrait Turned Round', 'What the Gardener Saw', 'Cold Tea at Eleven', 'The Key That Does Not Fit',
    'A Hand on the Banister', 'The Second Knock', 'Salt on the Threshold', 'One Chair Too Many',
];
const PLAIN = [
    'She counts the forks twice and says nothing about the thirteenth.', 'He laughs a beat too late and looks at the cellar door.',
    'The old clock says nine, though the soup has long gone cold.', 'Ask who moved the lamp from the stairs before supper began.',
    'A muddy glove lies under the chair that nobody will sit in.', 'She offers you her shawl and does not ask for it back.',
    'The bolt is stiff, yet somebody has oiled it since the morning.', 'He remembers the song but not who taught it to him.',
    'Rain has washed the lane clean of every footprint but one.', 'The twelfth plate is chipped, and only the cook knows why.',
    'You hear her humming in the pantry while the others argue.', 'Nobody wrote the letter, and everybody has read it.',
];
const NEATER = [
    'She counts the forks twice, then hides the thirteenth in her sleeve.', 'His laugh comes late, and his eyes go to the cellar door.',
    'The clock insists on nine. The soup went cold an hour ago.', 'Somebody moved the lamp from the stairs. Ask who, and when.',
    'One muddy glove waits under the chair that everyone avoids.', 'She lends you her shawl and never asks to have it back.',
    'The bolt is old and stiff, but the oil on it is fresh.', 'He knows every word of the song, and not who taught him.',
    'The rain has left a single footprint in the whole lane.', 'Only the cook can say how the twelfth plate was chipped.',
    'Her humming drifts from the pantry, under all the shouting.', 'No one admits to the letter. Everyone can quote it.',
];
const GOALS = [
    ['Find out who bolted the dining hall door before nine.', 'Press the guests for who bolted the hall door.'],
    ['Learn why the cook laid one place too many.', 'Get the cook to explain the extra place.'],
    ['Search the pantry before anybody clears the table.', 'Reach the pantry before the table is cleared.'],
    ['Walk her home and hear what she could not say inside.', 'See her home, and let her say the rest.'],
    ['Decide whom to trust with the cellar key.', 'Choose who carries the cellar key tonight.'],
];
const titles = new Map();

function sceneTitleFor(key) {
    if (!titles.has(key)) titles.set(key, SCENE_TITLES[titles.size % SCENE_TITLES.length]);
    return titles.get(key);
}

/** Realistic words for every blank a prompt lists. */
function filled(prompt, polished = false) {
    const value = {};
    let turn = 0;
    let goal = 0;
    for (const [, key, size, unit, rest] of prompt.matchAll(/^- "([^"]+)" \(([^)]*?) (characters|lines[^)]*|of the list)(?:, never more than \d+)?\): (.*)$/gm)) {
        const [least, most] = size.match(/\d+/g).map(Number);
        const cap = text => {
            const cut = text.slice(0, most ?? least);
            const whole = cut === text ? text : cut.slice(0, cut.lastIndexOf(' '));
            return whole.length >= least ? whole : cut;
        };
        if (unit === 'of the list') {
            const factIds = [...rest.matchAll(/\b(fact-[a-z0-9-]+):/gi)].map(match => match[1]);
            value[key] = factIds.length ? factIds.slice(0, least) : key.endsWith('dislikes') ? TAGS.slice(4, 7) : TAGS.slice(0, least);
        } else if (unit.startsWith('lines')) {
            value[key] = [{
                tag: 'narrate',
                text: polished
                    ? 'Rain beats against the leaded panes while the dining room candles gutter low.'
                    : 'The rain beats against the leaded panes and the candles shiver in the draft.',
            }];
        } else if (key.endsWith('.title') || key === 'title') {
            value[key] = cap(sceneTitleFor(key));
        } else if (key.endsWith('.goal')) {
            value[key] = cap(GOALS[goal++ % GOALS.length][polished ? 1 : 0]);
        } else if (key.includes('statement')) {
            value[key] = cap(polished ? 'I stayed beside the hearth until the clock stopped.' : 'I never left the parlour after the nine o’clock bell.');
        } else if (key.includes('answer') || key.includes('reply') || key.includes('press')) {
            value[key] = cap(polished ? 'The cellar latch clicked twice while everyone was seated.' : 'I heard the cellar latch click twice before the soup cooled.');
        } else if (key.includes('question') || key.includes('prompt')) {
            value[key] = cap('Who held the cellar key when the nine o’clock bell rang?');
        } else if (key.endsWith('.want') || key.endsWith('.fear') || key.endsWith('.tell')) {
            value[key] = cap(polished ? 'Keeps one hand near the tablecloth whenever the lock is named.' : 'Watches the dining hall door whenever anyone mentions the cellar key.');
        } else if (key.endsWith('.epilogue') || key.includes('ending')) {
            value[key] = cap(polished ? 'Morning breaks over the wet gravel as the hall door unbolts at last.' : 'At first light the hall door swings open and the guests step into the cold rain.');
        } else {
            value[key] = cap((polished ? NEATER : PLAIN)[turn++ % PLAIN.length]);
        }
    }
    return value;
}

function script() {
    const mode = { hold: '', yes: 0, pause: 0, failRevise: false };
    const seen = [];
    let release = () => {};
    let arrived = () => {};
    const say = content => ({ id: 'mock', object: 'chat.completion', model: 'mewmory-writer', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
    const answer = (prompt, writing, revising, polishing) => {
        const part = writing ?? revising ?? polishing;
        if (/preparing a Boxes & Kitties kamige/.test(prompt)) {
            return { questions: [{ plain: 'What kind of love story should it be?', suggestions: ['Slow Burn', 'Second Chance'] }, { plain: 'How dark may a bad ending go?', suggestions: ['Sad, never cruel', 'As dark as it needs'] }], characterChecks: [] };
        }
        if (/before the kamige is written/.test(prompt)) {
            return { greeting: 'Pull up a chair, friend.', questions: [{ id: 'q-1', text: 'So, what kind of love story should it be?' }, { id: 'q-2', text: 'And how dark may a bad ending go?' }] };
        }
        if (/You are checking words of a Boxes & Kitties kamige build/.test(prompt)) {
            const keys = [...new Set([...prompt.matchAll(/"(q\d+)": \{ "answer"/g)].map(match => match[1]))];
            const found = [
                { answer: 'yes', why: 'Nobody has said yet that the lamp was moved, but the guests already talk about it.', suggestion: 'Let the cook mention the lamp one scene earlier.' },
                { answer: 'yes', why: 'The cellar door was bolted at nine, yet a guest walks in from the lane at ten.', suggestion: 'Say outright that the side door stayed unlatched until ten.' },
            ];
            return { answers: Object.fromEntries(keys.map((key, n) => [key, n === 0 && mode.yes ? found[--mode.yes] : { answer: 'no', why: '', suggestion: '' }])) };
        }
        if (revising && mode.failRevise) return {};
        if (!part) return null;
        const blanks = filled(prompt, Boolean(revising || polishing));
        const told = EXTRA[part] ?? TOLD[part]?.value ?? TOLD[part];
        const value = Object.keys(blanks).length ? blanks : part === 'premise' ? { ...told, length: 'short', ...(revising ? { title: 'Thirteen for Supper' } : {}) } : told;
        return { value, coverage: revising ? 'There are thirteen guests now, and the title says so.' : `Wrote the ${part}.`, questions: [], characterChecks: [] };
    };
    return {
        seen, mode,
        hold(part) {
            mode.hold = part;
            const here = new Promise(resolve => { arrived = resolve; });
            const open = new Promise(resolve => { release = resolve; });
            mode.open = open;
            return { reached: () => here, release: () => { mode.hold = ''; release(); } };
        },
        async reply(body) {
            const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
            const writing = /You are writing one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            const revising = /You are revising one part of a Boxes & Kitties (?:kamige|campaign) build: (\w+)\./.exec(prompt)?.[1];
            const polishing = /It is one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            const id = writing ?? (revising ? `revise:${revising}` : polishing ? `polish:${polishing}` : '');
            seen.push(id);
            if (id && id === mode.hold) {
                const { open } = mode;
                arrived();
                await open;
            } else if (mode.pause) await new Promise(resolve => setTimeout(resolve, mode.pause));
            const found = answer(prompt, writing, revising, polishing);
            return say(found ? JSON.stringify(found) : openingScene(prompt));
        },
    };
}

/** Measures that a button stays on one line and meets the 44 px touch-target height. */
async function expectSingleLineTouchable(locator, label) {
    const metrics = await locator.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const target = element.querySelector('span') || element;
        const range = document.createRange();
        range.selectNodeContents(target);
        const lines = [...range.getClientRects()].filter(box => box.width > 1 && box.height > 1);
        const rows = [];
        for (const box of lines) {
            if (!rows.some(top => Math.abs(top - box.top) < 4)) rows.push(box.top);
        }
        return { height: rect.height, lineRows: rows.length, whiteSpace: getComputedStyle(element).whiteSpace, width: rect.width, scrollWidth: element.scrollWidth };
    });
    expect(metrics.height, `${label} touch target height`).toBeGreaterThanOrEqual(43.5);
    expect(metrics.lineRows, `${label} stays on one line (${JSON.stringify(metrics)})`).toBe(1);
    expect(metrics.scrollWidth, `${label} does not clip horizontally (${JSON.stringify(metrics)})`).toBeLessThanOrEqual(Math.ceil(metrics.width) + 2);
}

// Chromium with a hidden page and no connection stands in for a sleeping phone here. It does not freeze the page as a phone can.
test('a run finishes while the page is hidden and offline, and the page catches up on phone', async ({ app }, info) => {
    test.setTimeout(240000);
    const model = script();
    app.provider.mode.reply = model.reply;
    const { page } = await openAccount(app, { phone: true, activeConnection: true, configureSettings: LIVE_SETTINGS });
    const { build } = (await createBuild(featureRoot(path.join(app.dataRoot, 'default-user')), {
        kind: 'kamige', title: 'The Sleeping Supper',
        brief: { text: 'A supper for twelve in a house nobody leaves.', genres: ['gothic-horror'], mode: 'guided', kamige: { focus: 'both', script: 'ahead', polish: false } },
    })).body;
    const at = selector => page.locator(`${BUILDER} ${selector}`);
    const server = async () => (await page.request.get(`/api/boxes-and-kitties/builds/${build.id}`)).json();
    const runs = async () => (await (await page.request.get(`/api/boxes-and-kitties/generations?buildId=${build.id}`)).json()).generations;
    const show = hidden => page.evaluate(value => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
        document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    let started = 0;
    let lost = 0;
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith(`/builds/${build.id}/run`)) started += 1; });
    page.on('requestfailed', request => { if (request.url().includes(`/builds/${build.id}/job`)) lost += 1; });

    await openKamige(page);
    await press(page, page.locator(`${ROOT} .bk-new-game`), true);
    await press(page, page.locator(`${GALLERY} [data-bk-scn-tab="mine"]`), true);
    await press(page, page.locator(`${GALLERY} .bk-scn-card[data-build-id="${build.id}"] [data-bk-build-edit]`), true);
    await expect(page.locator(BUILDER)).toBeVisible({ timeout: 30000 });
    await at('[data-bk-bld-field="askFirst"]').uncheck();
    await expect(at('.bk-bld-primary')).toHaveText('Write the kamige');
    await page.evaluate(() => { globalThis.samePage = true; });
    const scenes = model.hold('scenes');
    await press(page, at('.bk-bld-primary'), true);
    await scenes.reached();
    await expect(at('.bk-bld-progress')).toHaveText(/^Writing .+: \d+ of \d+ steps done$/, { timeout: 30000 });

    // The connection goes, some words are typed, and the screen goes dark. The run goes on without the page.
    await page.context().setOffline(true);
    const words = 'A supper for twelve, and the thirteenth guest arrives soaked at midnight.';
    const brief = page.locator(`${PANEL} textarea`).first();
    await brief.fill(words);
    await show(true);
    scenes.release();
    await expect.poll(async () => (await runs()).map(run => [run.status, run.result?.failed ?? []]), { timeout: 120000 }).toEqual([['completed', []]]);
    expect((await server()).toWrite, 'every part is finished on the server').toEqual([]);
    await expect.poll(() => lost, { message: 'the page asked and was not answered', timeout: 15000 }).toBeGreaterThan(0);
    await expect(at('.bk-bld-primary'), 'the page knows nothing of it yet').toHaveText('Stop');
    expect((await server()).build.brief.text, 'nor has the server the new words').not.toBe(words);

    await page.context().setOffline(false);
    await show(false);
    await expect(at('.bk-bld-primary')).toHaveText('Play', { timeout: 30000 });
    await expect(at('.bk-bld-bar-note').first()).toHaveText(/^Wrote \d+ parts\.$/);
    await expect(brief).toHaveValue(words);
    await expect(at('.bk-bld-save')).toHaveText('Saved', { timeout: 15000 });
    const { build: saved, toWrite } = await server();
    expect([saved.brief.text, toWrite], 'the words are saved beside the finished parts').toEqual([words, []]);
    await settle(page);
    await screenshot(page, info, 'draft-after-sleep-phone');
    await press(page, at('.bk-bld-tab[data-bk-bld-tab="premise"]'), true);
    await expect(page.locator(PANEL)).toHaveAttribute('data-bk-bld-tab', 'premise');
    await expect(page.locator(`${PANEL} [data-bk-bld-card="premise"]`)).toContainText('Drafted');
    await press(page, page.locator(`${PANEL} [data-bk-bld-card="premise"]`).getByRole('button', { name: 'Open', exact: true }), true);
    await expect.poll(() => page.locator(`${PANEL} :is(input, textarea)`).evaluateAll(fields => fields.map(field => field.value))).toContain(saved.parts.premise.value.title);
    expect(await page.evaluate(() => globalThis.samePage), 'without a reload').toBe(true);
    expect([started, (await runs()).length], 'one run, asked for once').toEqual([1, 1]);
    expect(model.seen.filter(id => id === 'premise')).toHaveLength(1);
});

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`a model writes, changes and checks a kamige on ${size}`, async ({ app }, info) => {
        test.setTimeout(400000);
        const model = script();
        app.provider.mode.reply = model.reply;
        const video = VIDEOS ? { recordVideo: { dir: path.join(VIDEOS, `video-${size}`), size: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 } } } : {};
        const configureSettings = saved => {
            LIVE_SETTINGS(saved);
            saved.extension_settings ??= {};
            saved.extension_settings.connectionManager ??= { profiles: [] };
            saved.extension_settings.connectionManager.profiles ??= [];
            saved.extension_settings.connectionManager.profiles.push(
                { id: 'scenes-model', name: 'Scenes planner', api: 'custom', mode: 'cc', model: 'planner-large', 'api-url': app.provider.url },
                { id: 'testimony-model', name: 'Cross-examiner', api: 'custom', mode: 'cc', model: 'hearing-large', 'api-url': app.provider.url },
                { id: 'routes-model', name: 'Bond writer', api: 'custom', mode: 'cc', model: 'bonds-large', 'api-url': app.provider.url },
                { id: 'script-model', name: 'Script drafter', api: 'custom', mode: 'cc', model: 'script-large', 'api-url': app.provider.url },
            );
        };
        const { account, page: first } = await openAccount(app, { phone, activeConnection: true, configureSettings, contextOptions: video });
        let page = first;
        const faults = [];
        const watch = () => page.on('pageerror', error => faults.push(error.message));
        watch();
        const { build } = (await createBuild(featureRoot(path.join(app.dataRoot, 'default-user')), {
            kind: 'kamige', title: 'The Well Supper',
            brief: { text: 'A supper for twelve in a house nobody leaves.', genres: ['gothic-horror'], mode: 'guided', kamige: { focus: 'both', script: 'ahead', polish: true } },
        })).body;
        const at = selector => page.locator(`${BUILDER} ${selector}`);
        const primary = () => at('.bk-bld-primary');
        const show = async name => {
            await settle(page);
            expect(await layoutProblems(page), name).toEqual([]);
            await screenshot(page, info, `draft-${name}-${size}`);
        };
        /** Shows a place from its first line, just under the tab row. */
        const see = async (locator, name) => {
            await locator.evaluate(node => {
                node.style.scrollMarginTop = '46px';
                node.scrollIntoView({ block: 'start' });
                node.style.scrollMarginTop = '';
            });
            await show(name);
        };
        const top = () => page.locator(BUILDER).evaluate(node => {
            for (let box = node; box; box = box.parentElement) box.scrollTop = 0;
        });
        const tab = async id => {
            await press(page, at(`.bk-bld-tab[data-bk-bld-tab="${id}"]`), phone);
            await expect(page.locator(PANEL)).toHaveAttribute('data-bk-bld-tab', id);
            await expect(page.locator(`${PANEL} > *`)).toHaveCount(1);
        };
        const card = id => page.locator(`${PANEL} [data-bk-bld-card="${id}"]`);
        const open = async () => {
            await openKamige(page);
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await press(page, page.locator(`${GALLERY} [data-bk-scn-tab="mine"]`), phone);
            await press(page, page.locator(`${GALLERY} .bk-scn-card[data-build-id="${build.id}"] [data-bk-build-edit]`), phone);
            await expect(page.locator(BUILDER)).toBeVisible({ timeout: 30000 });
        };

        // Four more jobs can have a model of their own, visibly scrolled in the picker with distinct profiles.
        await open();
        if (phone) {
            const tabOverflow = await at('.bk-bld-tabs').evaluate(el => el.scrollWidth > el.clientWidth);
            expect(tabOverflow, 'kamige tabs overflow horizontally on phone').toBe(true);
        }
        const checkHeight = await at('.bk-accept').first().evaluate(el => el.getBoundingClientRect().height);
        expect(checkHeight, 'kamige brief checkbox meets 44px touch target').toBeGreaterThanOrEqual(43.5);

        await press(page, at('.bk-bld-writer .bk-bld-change'), phone);
        const sheet = page.locator('[data-bk-builder-sheet]');
        await press(page, sheet.locator('[data-bk-builder-mode="several"]'), phone);
        const roles = [
            ['scenes', 'Scenes and choices', 'profile:scenes-model'],
            ['testimony', 'Testimony and puzzles', 'profile:testimony-model'],
            ['routes', 'Routes and bonds', 'profile:routes-model'],
            ['script', 'Full script', 'profile:script-model'],
        ];
        for (const [key, label, value] of roles) {
            await expect(sheet.locator('[data-bk-builder-job] .bk-field-label').getByText(label, { exact: true })).toBeVisible();
            await sheet.locator(`select[data-bk-builder-model="${key}"]`).selectOption(value);
            await expect(sheet.locator('.bk-models-popup-status')).toContainText('Saved to your account.', { timeout: 15000 });
        }
        const pickerCheckHeight = await sheet.locator('.bk-check').first().evaluate(el => el.getBoundingClientRect().height);
        expect(pickerCheckHeight, 'model sheet checkbox meets 44px touch target').toBeGreaterThanOrEqual(43.5);
        await sheet.evaluate(el => { el.scrollTop = el.scrollHeight; });
        const sheetScrollable = await sheet.evaluate(el => el.scrollHeight > el.clientHeight);
        expect(sheetScrollable, 'model sheet visibly scrolls when Several models is open').toBe(true);
        await sheet.locator('.bk-field').filter({ has: page.locator('[data-bk-builder-model="scenes"]') }).last().evaluate(node => {
            node.style.scrollMarginTop = '4px';
            node.scrollIntoView({ block: 'start' });
        });
        await show('models');
        await press(page, sheet.locator('[data-bk-builder-mode="one"]'), phone);
        await expect(sheet.locator('.bk-models-popup-status')).toContainText('Saved to your account.', { timeout: 15000 });
        await press(page, page.locator('dialog.popup:has([data-bk-builder-sheet]) .popup-button-ok'), phone);
        await expect(sheet).toHaveCount(0);

        await expect(primary()).toHaveText('Ask me questions');
        await press(page, primary(), phone);
        await expect(at('.bk-bld-tab[data-bk-bld-tab="questions"]')).toHaveAttribute('aria-label', 'Questions, 2 waiting', { timeout: 30000 });
        await tab('questions');
        await expect(at('.bk-bld-question')).toHaveCount(2, { timeout: 30000 });
        await expect(primary()).toHaveText('Write the kamige');
        await top();
        await show('questions');

        // The job is found again after the page was closed, Stop keeps what was written, and Carry on finishes a saved, playable draft.
        const scenes = model.hold('scenes');
        model.mode.pause = 200;
        const began = Date.now();
        await press(page, primary(), phone);
        await scenes.reached();
        await expect(at('.bk-bld-progress')).toHaveText(/^Writing .+: \d+ of \d+ steps done$/, { timeout: 30000 });
        await top();
        await show('writing');
        console.log(`FILM ${size} writing ${Date.now() - began}`);
        await page.close();
        page = await account.open({ workspace: false, timeout: 30000 });
        watch();
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await open();
        const opened = Date.now();
        await expect(primary()).toHaveText('Stop', { timeout: 30000 });
        const stepsDone = async () => Number((await at('.bk-bld-progress').textContent()).match(/(\d+) of \d+/)?.[1]);
        await expect.poll(stepsDone).toBeGreaterThan(0);
        const doneAtStop = await stepsDone();
        await press(page, primary(), phone);
        await expect(primary()).toHaveText('Carry on', { timeout: 30000 });
        await expect(at('.bk-bld-bar-note').first()).toHaveText('Stopped. Everything already written stays.');
        await top();
        await show('stopped');
        scenes.release();
        const scriptGate = model.hold('script');
        const before = model.seen.filter(id => id === 'cast').length;
        await press(page, primary(), phone);
        await scriptGate.reached();
        await expect(at('.bk-bld-progress')).toHaveText(/^Carrying on with .+: \d+ of \d+ steps done$/, { timeout: 30000 });
        expect(await stepsDone(), 'Carry on goes on from the count at Stop').toBeGreaterThanOrEqual(doneAtStop);
        await top();
        await show('carrying-on');
        scriptGate.release();
        await expect(primary()).toHaveText('Play', { timeout: 120000 });
        await expect(at('.bk-bld-save')).toHaveText('Saved', { timeout: 15000 });
        const barNotes = await at('.bk-bld-bar-note').allTextContents();
        expect(barNotes.join(' ')).not.toMatch(/not written|did not finish/i);
        expect(await page.locator(BUILDER).innerText(), 'no raw code on the screen').not.toMatch(/value:missing|\bc\d+s\d+\.\w+/);
        const fetched = await (await page.request.get(`/api/boxes-and-kitties/builds/${build.id}`)).json();
        expect(fetched.toWrite, 'no kamige parts left unwritten after Carry on').toEqual([]);
        expect(model.seen.filter(id => id === 'cast').length).toBe(before);
        await top();
        await show('ready');
        console.log(`FILM ${size} finished ${Date.now() - opened}`);
        model.mode.pause = 0;

        // Polishing pass leaves a suggestion on written parts with single-line Use suggestion.
        await tab('scenes');
        const polishSuggest = card('layout').locator('.bk-bld-suggest');
        await expect(polishSuggest).toBeVisible({ timeout: 15000 });
        await expectSingleLineTouchable(polishSuggest.locator('.bk-bld-use'), `polish Use suggestion (${size})`);
        await see(polishSuggest, 'polish');

        // A locked part takes no change.
        await tab('premise');
        await press(page, card('premise').locator('.bk-bld-lock'), phone);
        await expect(card('premise').locator('.bk-bld-lock')).toHaveAttribute('aria-pressed', 'true');
        await expect(card('premise').locator('.bk-bld-change-open')).toBeHidden();
        await top();
        await show('locked');
        await press(page, card('premise').locator('.bk-bld-lock'), phone);
        await expect(card('premise').locator('.bk-bld-lock')).toHaveAttribute('aria-pressed', 'false');

        // Words typed while a change is being written stay, and the change waits beside them.
        const late = model.hold('revise:premise');
        await press(page, card('premise').locator('.bk-bld-change-open'), phone);
        await card('premise').locator('.bk-bld-revise textarea').fill('Make it thirteen.');
        await press(page, card('premise').locator('.bk-bld-ask-change'), phone);
        await late.reached();
        const opener = card('premise').locator('.bk-bld-open');
        if (await opener.getAttribute('aria-expanded') !== 'true') await press(page, opener, phone);
        await page.locator(`${PANEL} [data-bk-bld-field="premise.title"]`).fill('My own supper');
        await expect(at('.bk-bld-save')).toHaveText('Saved', { timeout: 15000 });
        late.release();
        await expect(card('premise').locator('.bk-bld-suggest')).toContainText('Thirteen for Supper', { timeout: 30000 });
        await expect(page.locator(`${PANEL} [data-bk-bld-field="premise.title"]`)).toHaveValue('My own supper');
        await expectSingleLineTouchable(card('premise').locator('.bk-bld-suggest .bk-bld-use'), `stale Use suggestion (${size})`);
        await see(card('premise').locator('.bk-bld-suggest'), 'stale');

        // The polished scenes were written from the old premise: that is said, and nobody is blamed for changing the scenes.
        await tab('scenes');
        const moved = card('layout').locator('.bk-bld-suggest .bk-bld-stale');
        await expect(moved).toHaveText('Something this suggestion was written from has changed. Check the suggestion, then use it again.', { timeout: 15000 });
        await moved.evaluate(node => {
            const box = node.closest('.bk-bld-suggest');
            box.style.scrollMarginBottom = '140px';
            box.scrollIntoView({ block: 'end' });
        });
        await show('out-of-date');

        await press(page, at('.bk-bld-version'), phone);
        await tab('brief');
        await press(page, at('[data-bk-bld-fine] summary').first(), phone);
        await expect(at('.bk-bld-version-row').first()).toBeVisible({ timeout: 15000 });
        await see(at('[data-bk-bld-fine] .bk-field').first(), 'versions');

        // Sample scene completes error-free, then pins cleanly on Opening.
        await tab('opening');
        await expect(card('opening').locator('.bk-bld-card-error')).toHaveCount(0);
        await press(page, page.locator(PANEL).getByRole('button', { name: 'Write a sample scene' }), phone);
        const sample = page.locator(`${PANEL} .bk-bld-suggest`);
        await expect(sample).toContainText('Dusk settles', { timeout: 30000 });
        await expect(card('opening').locator('.bk-bld-card-error')).toHaveCount(0);
        await expectSingleLineTouchable(sample.locator('.bk-bld-use'), `sample Use suggestion (${size})`);
        await expect(primary()).toHaveText('Play', { timeout: 15000 });
        await see(sample, 'sample');
        await press(page, sample.locator('.bk-bld-use'), phone);
        await expect(sample).toHaveCount(0, { timeout: 15000 });
        const openDetails = card('opening').locator('.bk-bld-open');
        if (await openDetails.getAttribute('aria-expanded') !== 'true') await press(page, openDetails, phone);
        await expect(page.locator(`${PANEL} [data-bk-bld-field="opening.pinned.text"]`)).toHaveValue(/Dusk settles/, { timeout: 15000 });
        await expect(at('.bk-bld-save')).toHaveText('Saved', { timeout: 15000 });
        await see(card('opening').getByText('Start at the locked dining hall door').first(), 'pinned-sample');

        // The check finds realistic continuity words, then nothing.
        const check = async yes => {
            model.mode.yes = yes ? 2 : 0;
            await tab('brief');
            const button = at('.bk-bld-review');
            if (!await button.isVisible()) await press(page, at('[data-bk-bld-fine] summary').first(), phone);
            await press(page, button, phone);
            await expect(at('.bk-bld-findings')).toBeVisible({ timeout: 30000 });
        };
        await check(true);
        await expect(at('.bk-bld-finding').first()).toContainText('The cellar door was bolted at nine');
        await expect(at('.bk-bld-finding')).toHaveCount(2);
        await expect(at('.bk-bld-findings')).not.toContainText('Plain words for');
        await see(at('.bk-bld-findings'), 'findings');
        await press(page, at('.bk-bld-findings-close'), phone);
        await check(false);
        await expect(at('.bk-bld-findings')).toContainText('Everything fits together. Nothing was changed.');
        await expect(at('.bk-bld-findings')).toHaveAttribute('aria-label', 'What the check found');
        await expect(at('.bk-bld-bar-note').first()).toHaveText('The check found nothing that needs a change.');
        await see(at('.bk-bld-findings'), 'clean');

        // A failed revision names the part in plain words and never prints raw validation codes.
        await tab('premise');
        model.mode.failRevise = true;
        await press(page, card('premise').locator('.bk-bld-change-open'), phone);
        await card('premise').locator('.bk-bld-revise textarea').fill('Rewrite the whole premise.');
        await card('premise').locator('.bk-bld-revise textarea').blur();
        await press(page, card('premise').locator('.bk-bld-ask-change'), phone);
        await expect(at('.bk-bld-job-alert')).toContainText('The suggestion for the premise was not written: the reply did not follow the table rules.', { timeout: 30000 });
        const failedNotice = await at('.bk-bld-job-alert').textContent();
        expect(failedNotice).not.toMatch(/value:missing|the reply could not be used/i);
        await top();
        await show('failed-human');
        model.mode.failRevise = false;

        // Play actually launches the drafted kamige cleanly.
        await press(page, primary(), phone);
        await expect(page.locator(BUILDER)).toHaveCount(0, { timeout: 30000 });
        await expect(page.getByRole('heading', { name: 'New kamige' })).toBeVisible({ timeout: 30000 });
        expect(faults).toEqual([]);
    });

    test(`Who can be bonded keeps invited and Game Master identities on ${size}`, async ({ app }, info) => {
        test.setTimeout(120000);
        const { page } = await openAccount(app, { phone });
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const gmId = 'gm-custom2345';
        const dir = gmDir(root, gmId);
        fs.mkdirSync(dir, { recursive: true });
        writeGmPack(root, {
            schema: 'bk.gm/1', id: gmId, kind: 'custom', displayName: 'Lady Marigold', status: 'ready',
            voiceSheet: { summary: 'Dry, warm, watchful.', cadence: 'Short measured sentences.', greetings: ['Take your seat.'], prompts: ['Your move.'], reactions: { win: ['Neat work.'], fail: ['Careless.'] }, avoid: ['No slang.'] },
            sprites: {}, portrait: null, createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z',
        });
        fs.writeFileSync(path.join(dir, 'source.json'), JSON.stringify({
            schema: GM_SOURCE_SCHEMA,
            avatar: 'marigold.png',
            cardHash: 'a'.repeat(64),
            fields: { name: 'Lady Marigold', description: 'Her amber spectacles case stays in her coat pocket.', creator_notes: 'SaffronWeatherVane private creator note.' },
        }));
        // Somebody without a card in the library cannot be newly chosen.
        const characters = path.join(app.dataRoot, 'default-user', 'characters');
        fs.mkdirSync(characters, { recursive: true });
        fs.writeFileSync(path.join(characters, 'mira.png'), makeCharacterPng({ name: 'Mira', description: 'A lamp keeper who counts every boat home.' }));
        const selection = createCastSelection(root, { items: [{ key: 'mira.png', name: 'Mira', role: 'Invited character' }] });
        const miraId = castGuestIdForAvatar('mira.png');
        const title = `Bond chooser ${size}`;
        const { body: created } = await createBuild(root, {
            kind: 'kamige',
            title,
            brief: { kamige: { focus: 'romance', script: 'live', bonded: [] } },
            setup: {
                gm: gmId,
                gmInStory: true,
                castSelection: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash },
            },
        });
        const { build: made } = await putBuild(root, created.build.id, {
            revision: created.build.revision,
            parts: { cast: { value: PART_VALUES.cast, status: 'edited' } },
        });

        await openKamige(page);
        await openBuild(page, title, phone);
        await openTab(page, 'brief', phone);
        const group = page.locator(`${BUILDER} [role="group"][aria-label="Who can be bonded with"]`);
        if (!await group.isVisible()) await press(page, page.locator(`${BUILDER} [data-bk-bld-fine] summary`).first(), phone);
        await expect(group).toBeVisible();
        await group.scrollIntoViewIfNeeded();
        await settle(page);
        const prefix = process.env.NECONYAN_V11_BOND_PREFIX || 'after';
        await screenshot(page, info, `${prefix}-${size}-bond-chooser`);

        // The real chooser is the saved build's public identity view, not a second test-only list.
        await expect(group).toContainText('Mira');
        await expect(group).toContainText('Lady Marigold');
        const view = await (await page.request.get(`/api/boxes-and-kitties/builds/${made.id}`)).json();
        expect(view.names.people.filter(person => person.id === miraId || person.id === 'npc-gm-avatar')).toEqual([
            { id: miraId, name: 'Mira', role: 'guest' },
            { id: 'npc-gm-avatar', name: 'Lady Marigold', role: 'Game Master' },
        ]);
        expect(JSON.stringify(view)).not.toContain('amber spectacles case');
        expect(JSON.stringify(view)).not.toContain('SaffronWeatherVane');

        for (const id of [miraId, 'npc-gm-avatar']) {
            const control = group.locator(`input[data-bk-bld-field="bonded.${id}"]`);
            await expect(control).not.toBeChecked();
            await press(page, group.locator(`label:has(input[data-bk-bld-field="bonded.${id}"])`), phone);
            await expect(control).toBeChecked();
        }
        await expect(page.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved', { timeout: 15000 });
        await expect.poll(async () => {
            const saved = await (await page.request.get(`/api/boxes-and-kitties/builds/${made.id}`)).json();
            return saved.build.brief.kamige.bonded;
        }).toEqual([miraId, 'npc-gm-avatar']);
        expect(await layoutProblems(page)).toEqual([]);

        await press(page, page.locator(`${BUILDER} .bk-bld-back`), phone);
        await press(page, page.getByRole('button', { name: 'Edit', exact: true }), phone);
        await expect(page.locator(BUILDER)).toBeVisible();
        await openTab(page, 'brief', phone);
        const reopened = page.locator(`${BUILDER} [role="group"][aria-label="Who can be bonded with"]`);
        if (!await reopened.isVisible()) await press(page, page.locator(`${BUILDER} [data-bk-bld-fine] summary`).first(), phone);
        await expect(reopened).toContainText('Mira');
        await expect(reopened).toContainText('Lady Marigold');
        await expect(reopened.locator(`input[data-bk-bld-field="bonded.${miraId}"]`)).toBeChecked();
        await expect(reopened.locator('input[data-bk-bld-field="bonded.npc-gm-avatar"]')).toBeChecked();
        await reopened.scrollIntoViewIfNeeded();
        await settle(page);
        await screenshot(page, info, `${prefix}-${size}-bond-reopen`);
        expect(await layoutProblems(page)).toEqual([]);
    });
}
