/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { requireBuild } from '../src/boxes-and-kitties/store/builds.js';
import { carryPath, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, contrastProblems, goToSetupStep, layoutProblems, openAccount, press, screenshot, settle, useAccent, useTheme } from './boxes-and-kitties-e2e-helpers.js';
import { openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

// The Maker's screen for kamige (milestone V10): its tabs, shutters, Simple Mode, typing that never
// reached the account, what a story warns of, and forgetting an Album with its build. No model is called.

const BUILDER = `${ROOT} .bk-bld`;
const PANEL = `${BUILDER} .bk-bld-panel`;
const GALLERY = `${ROOT} .bk-scn-gallery`;
const TABS = ['brief', 'questions', 'premise', 'world', 'cast', 'scenes', 'puzzles', 'routes', 'story', 'opening', 'party'];
// The Scenes tab begins with the chapters, the lines and the script as a whole.
const SCENES = `${PANEL} [data-bk-bld-card]:not([data-bk-bld-card="layout"], [data-bk-bld-card="talks"], [data-bk-bld-card="script"])`;
const WARNING = 'Murder, blood and gore, including your own death. Being buried alive.';
const ACCENTS = [['mint-glass', 'Neconyan Calico', 'rgba(110,231,183,1)'], ['plum-wine', 'Neconyan Calico Dark', 'rgba(126,34,206,1)']];

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`the Maker shows every part of a kamige on ${size}`, async ({ app }, info) => {
        test.setTimeout(400000);
        const { account, page: first } = await openAccount(app, { phone });
        let page = first;
        const faults = [];
        const watch = () => page.on('pageerror', error => faults.push(String(error.stack || error.message).split('\n').slice(0, 4).join(' | ')));
        watch();
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const make = async (scenarioId, more) => (await createBuild(root, { kind: 'kamige', scenarioId, ...more })).body.build.id;
        const open = await make('twelve-for-supper', { sealed: false, title: 'Supper, open' });
        const spare = await make('twelve-for-supper', { sealed: false, title: 'Supper, spare' });
        const sealed = await make('twelve-for-supper', { title: 'Supper, sealed' });
        const show = async name => {
            expect(await layoutProblems(page), name).toEqual([]);
            await screenshot(page, info, `${name}-${size}`);
        };
        const mine = async () => {
            await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
            await press(page, page.locator(`${GALLERY} [data-bk-scn-tab="mine"]`), phone);
        };
        const cardOf = id => page.locator(`${GALLERY} .bk-scn-card[data-build-id="${id}"]`);
        const tab = async id => {
            await press(page, page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab="${id}"]`), phone);
            await expect(page.locator(PANEL)).toHaveAttribute('data-bk-bld-tab', id);
            await expect(page.locator(`${PANEL} > *`)).toHaveCount(1);
        };
        const card = async id => {
            const opener = page.locator(`${PANEL} [data-bk-bld-card="${id}"] .bk-bld-open`);
            if (await opener.getAttribute('aria-expanded') !== 'true') await press(page, opener, phone);
            await expect(opener).toHaveAttribute('aria-expanded', 'true');
            return page.locator(`#bk-bld-edit-${id}`);
        };
        const simple = on => page.evaluate(enabled => {
            document.documentElement.classList.toggle('neconyan-simple-mode', enabled);
            window.dispatchEvent(new CustomEvent('neconyan:simple-mode-changed', { detail: { enabled } }));
        }, on);

        // What the story warns of stands on its card in Mine, sealed or not.
        await openKamige(page);
        await mine();
        for (const id of [open, sealed]) await expect(cardOf(id)).toContainText(WARNING);
        await expect(cardOf(sealed)).toContainText('Sealed');
        await expect(page.locator(`${GALLERY} [data-bk-scn-tab="surprise"]`)).toHaveCount(0);
        await show('maker-mine');

        await press(page, cardOf(open).locator('[data-bk-build-edit]'), phone);
        await expect(page.locator(BUILDER)).toBeVisible({ timeout: 30000 });
        const rail = await page.locator(`${BUILDER} .bk-bld-tabs`).evaluate(node => ({
            tabs: [...node.querySelectorAll('.bk-bld-tab')].filter(entry => !entry.hidden).map(entry => entry.dataset.bkBldTab),
            low: [...node.querySelectorAll('.bk-bld-tab')].filter(entry => entry.offsetHeight < 44 || entry.offsetWidth < 44).length,
            cut: [...node.querySelectorAll('.bk-bld-tab')].filter(entry => entry.scrollWidth > entry.clientWidth + 1).length,
            scrolls: node.scrollWidth > node.clientWidth,
        }));
        expect(rail).toEqual({ tabs: TABS, low: 0, cut: 0, scrolls: phone || rail.scrolls });

        for (const id of TABS) {
            await tab(id);
            const box = await page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab="${id}"]`).boundingBox();
            expect(box.x >= 0 && box.x + box.width <= page.viewportSize().width + 1, `${id} is in sight`).toBe(true);
            await expect(page.locator(`${BUILDER} button`).filter({ hasText: /campaign/i })).toHaveCount(0);
            await show(`maker-tab-${id}`);
        }
        // With no model connected a kamige is made by hand, so the bar keeps offering Play.
        await expect(page.locator(`${BUILDER} .bk-bld-primary`)).toHaveText('Play');

        // Secrets stay shut until asked for.
        await tab('puzzles');
        const hearing = await page.locator(`${PANEL} [data-bk-bld-card]`).nth(1).getAttribute('data-bk-bld-card');
        const editor = await card(hearing);
        const shutters = editor.locator('.bk-bld-shutter');
        expect(await shutters.count()).toBeGreaterThan(0);
        expect(await shutters.evaluateAll(nodes => nodes.filter(node => node.open).length)).toBe(0);
        await show('maker-hearing-shut');
        await press(page, page.locator(`${PANEL} [data-bk-bld-field="spoilers"]`), phone);
        expect(await shutters.evaluateAll(nodes => nodes.every(node => node.open))).toBe(true);
        await shutters.first().scrollIntoViewIfNeeded();
        await show('maker-hearing-open');

        await tab('scenes');
        const scene = await page.locator(SCENES).first().getAttribute('data-bk-bld-card');
        const written = await card(scene);
        const script = written.locator('.bk-bld-drawer').filter({ hasText: 'Script' }).last();
        await press(page, script.locator('summary').first(), phone);
        await expect(script.locator('textarea').first()).toBeVisible();
        await script.scrollIntoViewIfNeeded();
        await show('maker-script');

        for (const [name, theme, accent] of ACCENTS) {
            await useTheme(page, theme);
            await useAccent(page, accent);
            await settle(page);
            expect(await contrastProblems(page, { text: ['.bk-bld-tab', '.bk-bld-title', '.bk-bld-kicker', '.bk-bld-save', '.bk-bld-primary', '.bk-bld-open', '.bk-bld-chip'] }), name).toEqual([]);
            await show(`maker-${name}`);
        }
        await useTheme(page, 'Neconyan Calico');

        // Simple Mode takes the rarer settings away and deletes nothing.
        await tab('brief');
        const rules = () => press(page, page.locator(`${PANEL} .bk-bld-drawer > summary`).filter({ hasText: 'More rules' }), phone);
        await rules();
        for (const name of ['kamige.script', 'kamige.loops', 'meters.0.name', 'kamige.exactNumbers', 'kamige.systems.levels']) await expect(page.locator(`${PANEL} [data-bk-bld-field="${name}"]`)).toHaveCount(1);
        await simple(true);
        await tab('premise');
        await tab('brief');
        await rules();
        for (const name of ['kamige.script', 'kamige.loops', 'kamige.exactNumbers', 'kamige.systems.levels']) await expect(page.locator(`${PANEL} [data-bk-bld-field="${name}"]`)).toHaveCount(0);
        for (const name of ['kamige.focus', 'meters.0.name', 'kamige.systems.fights']) await expect(page.locator(`${PANEL} [data-bk-bld-field="${name}"]`)).toHaveCount(1);
        await show('maker-simple');
        await tab('puzzles');
        await expect(page.locator(`${PANEL} [data-bk-bld-field="spoilers"]`)).toHaveCount(0);
        await simple(false);

        // Words that never reached the account survive another tab and a closed page.
        await tab('premise');
        await card('premise');
        await page.route('**/api/boxes-and-kitties/builds/*', route => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
        const pitch = () => page.locator(`${PANEL} [data-bk-bld-field="premise.pitch"]`);
        await pitch().fill('Twelve plates, and one of them is for you.');
        await expect(page.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved on this device only', { timeout: 15000 });
        await tab('cast');
        await tab('premise');
        await card('premise');
        await expect(pitch()).toHaveValue('Twelve plates, and one of them is for you.');
        const visit = async () => {
            page = await account.open({ workspace: false, timeout: 30000 });
            watch();
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            await openKamige(page);
            await mine();
            await press(page, cardOf(open).locator('[data-bk-build-edit]'), phone);
        };
        await visit();
        await press(page, page.locator(`${BUILDER} .bk-bld-restore`), phone);
        await expect(page.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved', { timeout: 15000 });
        await tab('premise');
        await card('premise');
        await expect(pitch()).toHaveValue('Twelve plates, and one of them is for you.');
        await first.close();

        // A page closed in the middle of a word sends it on its way out.
        await pitch().fill('Twelve plates, and the last one is warm.');
        await page.close();
        await expect.poll(() => requireBuild(root, open).build.parts.premise.value.pitch, { timeout: 15000 }).toBe('Twelve plates, and the last one is warm.');
        await visit();
        await tab('premise');
        await card('premise');
        await expect(pitch()).toHaveValue('Twelve plates, and the last one is warm.');
        await expect(page.locator(`${BUILDER} .bk-bld-recover`)).toBeHidden();

        // A refusal at Play leads to the part and the card.
        await tab('cast');
        await card('people');
        await expect(page.locator(`${PANEL} [data-bk-bld-field$=".disposition"]`)).toHaveCount(0);
        await expect(page.locator('#bk-bld-edit-people')).toContainText('Six people the player can meet.');
        await page.locator(`${PANEL} [data-bk-bld-field="cast.5.secret"]`).fill('');
        await page.evaluate(() => document.activeElement?.blur());
        await expect(page.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved', { timeout: 15000 });
        await tab('brief');
        await press(page, page.locator(`${BUILDER} .bk-bld-primary`), phone);
        const problem = page.locator(`${BUILDER} .bk-bld-finding`).first();
        await expect(problem).toContainText('Person 6 needs a name, a role and a secret.', { timeout: 15000 });
        await show('maker-problems');
        await press(page, problem.locator('.bk-bld-lead'), phone);
        await expect(page.locator(PANEL)).toHaveAttribute('data-bk-bld-tab', 'cast');
        await expect(page.locator(`${PANEL} [data-bk-bld-card="people"] .bk-bld-open`)).toHaveAttribute('aria-expanded', 'true');

        // The sealed one can be played, and says what it warns of once more before it begins.
        await press(page, page.locator(`${BUILDER} .bk-bld-back`), phone);
        await expect(page.locator(BUILDER)).toHaveCount(0);
        await press(page, cardOf(sealed).locator('[data-bk-build-play]'), phone);
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-step-index="1"]`)).toHaveAttribute('aria-current', 'step', { timeout: 30000 });
        // Play makes the draft first and then opens the second step itself.
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-step-index="1"]`)).toHaveAttribute('aria-current', 'step', { timeout: 30000 });
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        await goToSetupStep(page, 'terms', phone);
        const notes = page.locator(`${ROOT} .bk-setup li:visible`).filter({ hasText: WARNING });
        await expect(notes).toHaveCount(1);
        await notes.scrollIntoViewIfNeeded();
        await show('maker-warning');

        // Deleting a kamige asks about its Album.
        const ending = bundledKamige().entries['twelve-for-supper'].world.sealed.endings[0];
        fs.mkdirSync(path.dirname(carryPath(root, open)), { recursive: true });
        fs.writeFileSync(carryPath(root, open), JSON.stringify({
            schema: 'bk.carry/1', key: open, title: 'Supper, open', total: 7, pictures: {}, forgotten: { runs: [], pictures: [] },
            runs: { endedgame00000000000: { family: 'endedgame00000000000', ending: ending.id, title: ending.title, own: true, route: 'bryony', story: null, facts: [], endedAt: '2026-12-24T10:00:00.000Z' } },
        }));
        await press(page, page.locator(`${ROOT} .bk-setup .bk-back`).first(), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await mine();

        // Tick boxes answer to their words, and are tall enough for a thumb.
        await press(page, cardOf(spare).locator('[data-bk-build-edit]'), phone);
        await expect(page.locator(BUILDER)).toBeVisible({ timeout: 30000 });
        const field = name => page.locator(`${PANEL} [data-bk-bld-field="${name}"]`);
        const drawerOf = (within, label) => within.locator('details').filter({ has: page.locator('summary', { hasText: label }) }).last();
        await tab('brief');
        await press(page, drawerOf(page.locator(PANEL), 'More rules').locator('summary').first(), phone);
        const labels = page.locator(`${PANEL} .bk-accept:visible`);
        const heights = await labels.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
        expect(heights.length).toBeGreaterThan(3);
        expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
        const fights = field('kamige.systems.fights');
        const before = await fights.isChecked();
        await press(page, labels.filter({ has: page.locator('[data-bk-bld-field="kamige.systems.fights"]') }).locator('span').first(), phone);
        await expect(fights).toBeChecked({ checked: !before });
        await fights.scrollIntoViewIfNeeded();
        await show('fix-tick-boxes');

        // What opens a route is a secret; a route the player picks needs its question instead.
        await tab('routes');
        await card('routes');
        const asked = await field('routes.lock.ask.prompt').inputValue();
        expect(asked).toContain('This choice decides whose story you follow');
        for (const at of [0, 1, 2]) await expect(field(`routes.lock.ask.options.${at}.label`)).not.toHaveValue('');
        await show('fix-route-question');
        await field('routes.lock.mode').selectOption('earned');
        const opens = page.locator('#bk-bld-edit-routes .bk-bld-shutter');
        await expect(opens).toHaveCount(1, { timeout: 15000 });
        await expect(field('routes.lock.ask.prompt')).toHaveCount(0);
        await expect(field('routes.lock.stage')).toBeHidden();
        await show('fix-route-shut');
        await press(page, opens.locator('summary').first(), phone);
        await expect(field('routes.lock.stage')).toBeVisible();
        // A choice stands a second time only where its dropdown cuts it: a phone loses the last letter of this one.
        const mode = field('routes.lock.mode');
        const whole = page.locator('#bk-bld-edit-routes .bk-bld-chosen', { hasText: 'Whoever is closest, if close enough' });
        await expect(whole).toBeVisible({ visible: phone });
        await mode.evaluate(node => { node.style.width = '9rem'; });
        await expect(whole).toBeVisible();
        await mode.evaluate(node => { node.style.width = ''; });
        await expect(whole).toBeVisible({ visible: phone });
        await show('fix-route-open');
        await field('routes.lock.mode').selectOption('chosen');
        await expect(field('routes.lock.ask.prompt')).toHaveValue(asked, { timeout: 15000 });

        // Words are asked about before they go; an empty entry goes at once.
        await tab('puzzles');
        const hearings = page.locator(`${PANEL} [data-bk-bld-card^="hearing-"]`);
        await card('puzzle-list');
        const were = await hearings.count();
        await press(page, page.locator(`${PANEL} [data-bk-bld-add="testimony"]`), phone);
        await expect(hearings).toHaveCount(were + 1);
        // A new entry opens by itself; a press before that would shut it again.
        await expect(hearings.last().locator('.bk-bld-open')).toHaveAttribute('aria-expanded', 'true');
        const blank = await card(await hearings.last().getAttribute('data-bk-bld-card'));
        await press(page, blank.getByRole('button', { name: 'Remove this testimony' }), phone);
        await expect(hearings).toHaveCount(were);
        const kept = await page.locator(`${PANEL} [data-bk-bld-card]`).nth(1).getAttribute('data-bk-bld-card');
        const full = await card(kept);
        await press(page, full.getByRole('button', { name: 'Remove this testimony' }), phone);
        const sure = full.getByRole('button', { name: 'Delete for good' });
        await expect(sure).toBeVisible();
        await sure.scrollIntoViewIfNeeded();
        await show('fix-remove-asks');
        await expect(page.locator(`${PANEL} [data-bk-bld-card="${kept}"]`)).toHaveCount(1);

        // The box for a line is as tall as its words.
        await tab('scenes');
        const lined = await card(await page.locator(SCENES).first().getAttribute('data-bk-bld-card'));
        const drawer = lined.locator('.bk-bld-drawer').filter({ hasText: 'Script' }).last();
        await press(page, drawer.locator('summary').first(), phone);
        const words = drawer.locator('textarea').first();
        await words.fill('The last plate is still warm, and nobody at the table will say why. '.repeat(9).slice(0, 600));
        await expect.poll(() => words.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
        await words.scrollIntoViewIfNeeded();
        await show('fix-long-line');

        // Clearing the chapters keeps a version first, and that version brings them back.
        const laidOut = () => requireBuild(root, spare).build.parts.scenes?.value?.scenes?.length ?? 0;
        const chapters = laidOut();
        expect(chapters).toBeGreaterThan(0);
        const clear = page.locator(`${PANEL} .bk-bld-clear`);
        if (!await clear.isVisible()) await card(await page.locator(`${PANEL} [data-bk-bld-card]`).first().getAttribute('data-bk-bld-card'));
        await press(page, clear, phone);
        await expect(clear).toContainText('Save a version and clear');
        await expect(page.locator(PANEL)).toContainText('A version is saved first');
        await clear.scrollIntoViewIfNeeded();
        await show('fix-clear-asks');
        // While words cannot be saved nothing is cleared, and they stay.
        const builds = '**/api/boxes-and-kitties/builds/*';
        await page.route(builds, route => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
        await page.evaluate(() => document.querySelector('#bk-root .bk-bld').bkBuilder.state.editTitle('Supper, typed while offline'));
        await press(page, clear, phone);
        await expect(page.locator(PANEL)).toContainText('That did not work, so nothing was changed. Try again.');
        expect(laidOut()).toBe(chapters);
        await show('fix-clear-failed');
        await page.unroute(builds);
        await press(page, clear, phone);
        await expect(page.locator(`${PANEL} .bk-bld-lay`)).toBeVisible({ timeout: 15000 });
        expect(laidOut()).toBe(0);
        await tab('brief');
        await press(page, page.locator(`${PANEL} summary`).filter({ hasText: 'Fine-tuning' }), phone);
        const version = page.locator(`${PANEL} .bk-bld-version-row`).filter({ hasText: 'Before clearing the chapters' });
        await expect(version).toHaveCount(1);
        await version.scrollIntoViewIfNeeded();
        await show('fix-clear-version');
        await press(page, version.locator('.bk-bld-version-restore'), phone);
        await expect.poll(laidOut, { timeout: 15000 }).toBe(chapters);
        await press(page, page.locator(`${BUILDER} .bk-bld-back`), phone);
        await expect(page.locator(BUILDER)).toHaveCount(0);

        const bin = cardOf(open).locator('[data-bk-build-delete]');
        await press(page, bin, phone);
        await press(page, bin, phone);
        const question = cardOf(open).locator('.bk-scn-album');
        await expect(question).toContainText('Forget its Album too?');
        await expect(question).toContainText('If you keep it, the endings you found stay in your Album. If you forget it, they go with the kamige.');
        for (const box of await question.locator('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
        await question.scrollIntoViewIfNeeded();
        await show('maker-delete-album');
        await press(page, question.getByRole('button', { name: 'Forget it' }), phone);
        await expect(cardOf(open)).toHaveCount(0);
        expect(Object.keys(JSON.parse(fs.readFileSync(carryPath(root, open), 'utf8')).runs)).toEqual([]);
        expect(faults).toEqual([]);
    });
}
