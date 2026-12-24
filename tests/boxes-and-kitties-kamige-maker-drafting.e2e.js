import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { LIVE_SETTINGS, openingScene } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, layoutProblems, openAccount, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

// A kamige written by a model in the Maker (milestone V11): its models, the questions, the progress,
// Stop and Carry on across a closed page, a late change, a lock, versions, the sample scene and the
// check. The model is scripted and answers from the blanks each prompt lists.

const BUILDER = `${ROOT} .bk-bld`;
const PANEL = `${BUILDER} .bk-bld-panel`;
const GALLERY = `${ROOT} .bk-scn-gallery`;
const VIDEOS = process.env.NECONYAN_BK_SCREENS_DIR;
const TOLD = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8'))).parts;
const LEADS = ['The Shut Pantry', 'The Stopped Clock'].map(title => ({
    title, goal: 'Find out why it was shut before supper.', holder: null, skill: 'Read the marks on the door with care.', costly: 'Force the lock and spoil what is inside.',
}));
const TAGS = ['honest', 'teasing', 'protective', 'blunt', 'playful', 'gentle', 'patient', 'bold'];

/** Plain words for every blank a prompt lists. */
function filled(prompt) {
    const value = {};
    for (const [, key, size, unit] of prompt.matchAll(/^- "([^"]+)" \(([^)]*?) (characters|lines[^)]*|of the list)\): /gm)) {
        const [least, most] = size.match(/\d+/g).map(Number);
        if (unit === 'of the list') value[key] = key.endsWith('dislikes') ? TAGS.slice(4, 7) : TAGS.slice(0, least);
        else if (unit.startsWith('lines')) value[key] = [{ tag: 'narrate', text: 'The rain has not stopped.' }];
        else value[key] = `Plain words for ${key}`.slice(0, most ?? least);
    }
    return value;
}

function script() {
    const mode = { hold: '', yes: false, pause: 0 };
    const seen = [];
    let release = () => {};
    let arrived = () => {};
    const say = content => ({ id: 'mock', object: 'chat.completion', model: 'mewmory-writer', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
    const answer = (prompt, writing, revising) => {
        const part = writing ?? revising;
        if (/preparing a Boxes & Kitties kamige/.test(prompt)) {
            return { questions: [{ plain: 'What kind of love story should it be?', suggestions: ['Slow Burn', 'Second Chance'] }, { plain: 'How dark may a bad ending go?', suggestions: ['Sad, never cruel', 'As dark as it needs'] }], characterChecks: [] };
        }
        if (/before the kamige is written/.test(prompt)) {
            return { greeting: 'Pull up a chair, friend.', questions: [{ id: 'q-1', text: 'So, what kind of love story should it be?' }, { id: 'q-2', text: 'And how dark may a bad ending go?' }] };
        }
        if (/You are checking words of a Boxes & Kitties kamige build/.test(prompt)) {
            const keys = [...new Set([...prompt.matchAll(/"(q\d+)": \{ "answer"/g)].map(match => match[1]))];
            return { answers: Object.fromEntries(keys.map((key, n) => [key, mode.yes && n === 0 ? { answer: 'yes', why: 'Both can be true at once.', suggestion: 'Say outright that the door was never opened.' } : { answer: 'no', why: '', suggestion: '' }])) };
        }
        if (!part) return null;
        const blanks = filled(prompt);
        const told = part === 'puzzles' ? LEADS : TOLD[part]?.value ?? TOLD[part];
        const value = Object.keys(blanks).length ? blanks : part === 'premise' ? { ...told, length: 'short', ...(revising ? { title: 'Thirteen for Supper' } : {}) } : told;
        return { value, coverage: `Wrote the ${part}.`, questions: [], characterChecks: [] };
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
            const revising = /You are revising one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            const id = writing ?? (revising ? `revise:${revising}` : '');
            seen.push(id);
            if (id && id === mode.hold) {
                const { open } = mode;
                arrived();
                await open;
            } else if (mode.pause) await new Promise(resolve => setTimeout(resolve, mode.pause));
            const found = answer(prompt, writing, revising);
            return say(found ? JSON.stringify(found) : openingScene(prompt));
        },
    };
}

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`a model writes, changes and checks a kamige on ${size}`, async ({ app }, info) => {
        test.setTimeout(400000);
        const model = script();
        app.provider.mode.reply = model.reply;
        const video = VIDEOS ? { recordVideo: { dir: path.join(VIDEOS, `video-${size}`), size: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 } } } : {};
        const { account, page: first } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS, contextOptions: video });
        let page = first;
        const faults = [];
        const watch = () => page.on('pageerror', error => faults.push(error.message));
        watch();
        const { build } = (await createBuild(featureRoot(path.join(app.dataRoot, 'default-user')), {
            kind: 'kamige', title: 'Supper, drafted',
            brief: { text: 'A supper for twelve in a house nobody leaves.', genres: ['gothic-horror'], mode: 'guided', kamige: { focus: 'both', script: 'ahead' } },
        })).body;
        const at = selector => page.locator(`${BUILDER} ${selector}`);
        const primary = () => at('.bk-bld-primary');
        const show = async name => {
            await settle(page);
            expect(await layoutProblems(page), name).toEqual([]);
            await screenshot(page, info, `draft-${name}-${size}`);
        };
        const see = async (locator, name) => {
            await locator.scrollIntoViewIfNeeded();
            await show(name);
        };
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

        // Four more jobs can have a model of their own.
        await open();
        await press(page, at('.bk-bld-writer .bk-bld-change'), phone);
        const sheet = page.locator('[data-bk-builder-sheet]');
        await press(page, sheet.locator('[data-bk-builder-mode="several"]'), phone);
        for (const job of ['Scenes and choices', 'Testimony and puzzles', 'Routes and bonds', 'Full script']) await expect(sheet.locator('[data-bk-builder-job] .bk-field-label').getByText(job, { exact: true })).toBeVisible();
        await see(sheet.locator('[data-bk-builder-job]').getByText('Scenes and choices', { exact: true }), 'models');
        await press(page, sheet.locator('[data-bk-builder-mode="one"]'), phone);
        await press(page, page.locator('dialog.popup:has([data-bk-builder-sheet]) .popup-button-ok'), phone);
        await expect(sheet).toHaveCount(0);

        await expect(primary()).toHaveText('Ask me questions');
        await press(page, primary(), phone);
        await expect(at('.bk-bld-tab[data-bk-bld-tab="questions"]')).toHaveAttribute('aria-label', 'Questions, 2 waiting', { timeout: 30000 });
        await tab('questions');
        await expect(at('.bk-bld-question')).toHaveCount(2, { timeout: 30000 });
        await show('questions');

        // The job is found again after the page was closed, and Stop keeps what was written.
        await expect(primary()).toHaveText('Write the kamige');
        const scenes = model.hold('scenes');
        model.mode.pause = 250;
        const began = Date.now();
        await press(page, primary(), phone);
        await scenes.reached();
        await expect(at('.bk-bld-progress')).toHaveText(/^Writing .+: \d+ of \d+ steps done$/, { timeout: 30000 });
        await show('writing');
        console.log(`FILM ${size} writing ${Date.now() - began}`);
        await page.close();
        page = await account.open({ workspace: false, timeout: 30000 });
        watch();
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await open();
        const opened = Date.now();
        await expect(primary()).toHaveText('Stop', { timeout: 30000 });
        await press(page, primary(), phone);
        await expect(primary()).toHaveText('Carry on', { timeout: 30000 });
        await expect(at('.bk-bld-bar-note').first()).toHaveText('Stopped. Everything already written stays.');
        await show('stopped');
        scenes.release();
        const before = model.seen.filter(id => id === 'cast').length;
        await press(page, primary(), phone);
        await expect(primary()).toHaveText('Play', { timeout: 120000 });
        expect(model.seen.filter(id => id === 'cast').length).toBe(before);
        console.log(`FILM ${size} finished ${Date.now() - opened}`);
        model.mode.pause = 0;

        // A locked part takes no change.
        await tab('premise');
        await press(page, card('premise').locator('.bk-bld-lock'), phone);
        await expect(card('premise').locator('.bk-bld-lock')).toHaveAttribute('aria-pressed', 'true');
        await expect(card('premise').locator('.bk-bld-change-open')).toBeHidden();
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
        await see(card('premise').locator('.bk-bld-suggest'), 'stale');

        await press(page, at('.bk-bld-version'), phone);
        await tab('brief');
        await press(page, at('[data-bk-bld-fine] summary').first(), phone);
        await expect(at('.bk-bld-version-row').first()).toBeVisible({ timeout: 15000 });
        await see(at('.bk-bld-version-row').first(), 'versions');

        await tab('opening');
        await press(page, page.locator(PANEL).getByRole('button', { name: 'Write a sample scene' }), phone);
        const sample = page.locator(`${PANEL} .bk-bld-suggest`);
        await expect(sample).toContainText('Dusk settles', { timeout: 30000 });
        await see(sample, 'sample');

        // The check finds something, then nothing.
        const check = async yes => {
            model.mode.yes = yes;
            await tab('brief');
            const button = at('.bk-bld-review');
            if (!await button.isVisible()) await press(page, at('[data-bk-bld-fine] summary').first(), phone);
            await press(page, button, phone);
            await expect(at('.bk-bld-findings')).toBeVisible({ timeout: 30000 });
        };
        await check(true);
        await expect(at('.bk-bld-finding').first()).toContainText('Both can be true at once.');
        await see(at('.bk-bld-findings'), 'findings');
        await press(page, at('.bk-bld-findings-close'), phone);
        await check(false);
        await expect(at('.bk-bld-findings')).toContainText('Everything fits together. Nothing was changed.');
        await expect(at('.bk-bld-findings')).toHaveAttribute('aria-label', 'What the check found');
        await expect(at('.bk-bld-bar-note').first()).toHaveText('The check found nothing that needs a change.');
        await see(at('.bk-bld-findings'), 'clean');
        expect(faults).toEqual([]);
    });
}
