/* global document, getComputedStyle, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { emptyPartValue } from '../src/boxes-and-kitties/builder/model.js';
import { updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { LIVE_SETTINGS, buildFile, importBuild } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { ROUTE_TYPE, script } from './boxes-and-kitties-kamige-maker-model.js';

// Playing, drawing and converting kamige builds (milestone V12). Play writes what is missing into
// the build itself, after asking; Surprise Me draws a sealed kamige; a kept one opens as a copy; a
// campaign build becomes a kamige of its own.

test.describe.configure({ mode: 'serial' });

const BUILDER = `${ROOT} .bk-bld`;
const GALLERY = `${ROOT} .bk-scn-gallery`;
const VIDEOS = process.env.NECONYAN_BK_SCREENS_DIR;
const SIZES = { phone: { width: 393, height: 852 }, desktop: { width: 1280, height: 900 } };

// 'Play' fills its own row on a build card, however many buttons follow it.
async function playAlone(card) {
    const [play, ...rest] = await card.locator('.bk-scn-actions > *').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(({ y, width }) => ({ y, width })));
    const row = await card.locator('.bk-scn-actions').evaluate(node => node.clientWidth - parseFloat(getComputedStyle(node).paddingLeft) - parseFloat(getComputedStyle(node).paddingRight));
    expect(Math.abs(play.width - row)).toBeLessThanOrEqual(1);
    expect(rest.filter(box => box.y <= play.y)).toEqual([]);
}

for (const [size, viewport] of Object.entries(SIZES)) {
    const phone = size === 'phone';

    async function start(app, info) {
        const model = script();
        app.provider.mode.reply = model.reply;
        const { page } = await openAccount(app, {
            phone, activeConnection: true, configureSettings: LIVE_SETTINGS,
            contextOptions: VIDEOS ? { recordVideo: { dir: path.join(VIDEOS, `video-${size}`), size: viewport } } : {},
        });
        const faults = [];
        page.on('pageerror', error => faults.push(String(error?.message || error)));
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        return {
            model, page, root, faults,
            bytes: id => fs.readFileSync(path.join(root, 'builds', id, 'build.json'), 'utf8'),
            stored: id => JSON.parse(fs.readFileSync(path.join(root, 'builds', id, 'build.json'), 'utf8')),
            card: id => page.locator(`${GALLERY} .bk-scn-card[data-build-id="${id}"]:visible`),
            tap: target => press(page, target, phone),
            async show(name) {
                await page.mouse.move(0, 0);
                await settle(page);
                expect(await layoutProblems(page), name).toEqual([]);
                await screenshot(page, info, `v12-${name}-${size}`);
            },
            /** Loads the page again. The mode switch is only honoured once the app has started. */
            async reload() {
                await page.reload();
                await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
                await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            },
            /** Opens New game on one tab. */
            async gallery(tab, open = openKamige) {
                if (open) {
                    await open(page);
                    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
                }
                await press(page, page.locator(`${GALLERY} [data-bk-scn-tab="${tab}"]`), phone);
            },
            async begin() {
                await goToSetupStep(page, 'character', phone);
                await page.locator('#bk-setup-name').fill('Pip');
                await goToSetupStep(page, 'terms', phone);
                await press(page, page.locator('#bk-setup-accept'), phone);
                await press(page, page.locator(`${ROOT} .bk-begin`), phone);
                await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
                await settled(page);
            },
        };
    }

    // Mine is step 1 of the same pages, so only step 2 says that Play has opened the setup.
    const setupOpen = async page => {
        const step = page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="gm"]`);
        await expect(step).toHaveAttribute('aria-current', 'step', { timeout: 90000 });
        await expect(step).toBeVisible();
    };

    // The first test of a run also starts the server for the first time, which takes the most memory,
    // so the shortest one goes first.
    test(`makes a kamige from a campaign build on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const { bytes, card, faults, gallery, page, reload, show, stored, tap } = await start(app, info);
        await openMode(page);
        const { id } = await importBuild(page, buildFile('The Lantern Road', { complete: true }));
        const before = bytes(id);
        await reload();
        await gallery('mine', openMode);
        await card(id).scrollIntoViewIfNeeded();
        await playAlone(card(id));
        await show('convert');
        await tap(card(id).locator('[data-bk-build-kamige]'));
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toContainText('is in Kamige Maker, under Mine. This campaign build is unchanged.');
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toBeInViewport({ ratio: 1 });
        await show('converted');
        expect(bytes(id)).toBe(before);
        await expect(page.locator(`${GALLERY} .bk-scn-card[data-build-id]`)).toHaveCount(1);

        await tap(page.locator(`${ROOT} .bk-back:visible`));
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await reload();
        await gallery('mine');
        const made = page.locator(`${GALLERY} .bk-scn-card[data-build-id]`);
        await expect(made).toHaveCount(1);
        await show('converted-kamige');
        await expect(made).not.toHaveAttribute('data-build-id', id);
        const copy = await made.evaluate(element => element.dataset.buildId);
        expect(stored(copy).kind).toBe('kamige');
        expect(stored(copy).parts.places.value.map(place => place.name)).toEqual(JSON.parse(before).parts.places.value.map(place => place.name).slice(0, 6));
        expect(faults).toEqual([]);
    });

    test(`writes what is missing, then plays it on ${size}`, async ({ app }, info) => {
        test.setTimeout(400000);
        const { begin, card, faults, gallery, model, page, reload, root, show, stored, tap } = await start(app, info);
        const { body } = await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false });
        const { id } = body.build;
        await updateBuild(root, id, {}, build => {
            for (const part of ['finale', 'loot']) build.parts[part] = { ...build.parts[part], value: emptyPartValue(part, 'kamige'), status: 'empty' };
            return build;
        });
        const before = stored(id);

        await gallery('mine');
        await show('mine');
        await tap(card(id).locator('[data-bk-build-play]'));
        const question = page.locator(`${BUILDER} .bk-scn-album`);
        await expect(question).toContainText('Write what is missing?');
        await expect(question).toContainText('A version is saved first.');
        await expect(question).toContainText('Writing can take several minutes.');
        expect(model.seen, 'nothing is written before the player says so').toEqual([]);
        await show('missing');
        await tap(question.getByRole('button', { name: 'Cancel' }));
        await expect(question).toBeHidden();
        expect([model.seen, stored(id).parts]).toEqual([[], before.parts]);
        await tap(page.locator(`${BUILDER} .bk-bld-back`));
        await tap(card(id).locator('[data-bk-build-play]'));
        await expect(question).toBeVisible();

        const writes = [];
        page.on('request', request => {
            if (request.method() === 'POST' && request.url().endsWith(`/builds/${id}/run`)) writes.push(request.url());
        });
        const gate = model.hold('finale');
        await tap(question.locator('.bk-bld-rest'));
        await gate.reached();
        await expect(question).toBeHidden();
        await show('writing');

        // The page may be left. The same kamige goes on being written, and Play finds it again.
        await reload();
        await expect(page.locator(BUILDER)).toBeVisible();
        await tap(page.locator(`${BUILDER} .bk-bld-back`));
        await gallery('mine', null);
        await tap(card(id).locator('[data-bk-build-play]'));
        await expect(page.locator(`${BUILDER} .bk-bld-progress`)).toBeVisible();
        await expect(question, 'nothing is asked while it is being written').toBeHidden();
        await expect(page.locator(`${BUILDER} .bk-bld-job-alert`), 'a running finish job no longer shows the missing-parts refusal').toBeEmpty();
        expect(writes).toHaveLength(1);

        // Replay the existing build response to exercise rediscovery from Surprise Me, too.
        await tap(page.locator(`${BUILDER} .bk-bld-back`));
        await gallery('surprise', null);
        await page.route('**/api/boxes-and-kitties/builds', route => route.request().method() === 'POST'
            ? route.fulfill({ status: 201, json: { build: stored(id) } })
            : route.continue());
        await tap(page.locator(`${GALLERY} .bk-srp-draw`));
        await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-build-id', id);
        await expect(page.locator(`${BUILDER} .bk-bld-progress`)).toBeVisible();
        expect(writes).toHaveLength(1);
        gate.release();
        await setupOpen(page);
        expect(writes).toHaveLength(1);

        const after = stored(id);
        expect(after.parts.finale.value.length).toBeGreaterThan(0);
        for (const part of Object.keys(before.parts).filter(name => !['finale', 'loot'].includes(name))) {
            expect(after.parts[part].value, part).toEqual(before.parts[part].value);
        }
        await begin();
        await show('begun');
        expect(stored(id).plays.length).toBe(1);
        expect(faults).toEqual([]);
    });

    test(`plays the same kamige twice on ${size}`, async ({ app }, info) => {
        test.setTimeout(400000);
        const { begin, bytes, card, faults, gallery, model, page, reload, root, show, stored, tap } = await start(app, info);
        const { body } = await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false });
        const { id } = body.build;
        const { plays: none, ...whole } = JSON.parse(bytes(id));
        expect(none).toEqual([]);
        for (const times of [1, 2]) {
            await gallery('mine');
            await tap(card(id).locator('[data-bk-build-play]'));
            await setupOpen(page);
            await begin();
            const { plays, ...rest } = stored(id);
            expect(rest, 'the kamige is not used up').toEqual(whole);
            expect(plays.length).toBe(times);
            await reload();
        }
        await openKamige(page);
        const tellings = page.locator(`${ROOT} .bk-card-meta`).filter({ hasText: /Telling [12]/ });
        await expect(tellings).toHaveCount(2);
        for (const index of [1, 2]) await expect(tellings.filter({ hasText: `Telling ${index}` })).toHaveCount(1);
        await show('hall-tellings');

        expect(model.seen, 'a whole kamige needs nothing written').toEqual([]);
        expect(faults).toEqual([]);
    });

    test(`retries the first Maker lookup, then draws a sealed kamige, keeps it and opens a copy on ${size}`, async ({ app }, info) => {
        test.setTimeout(400000);
        const { begin, card, faults, gallery, model, page, reload, root, show, stored, tap } = await start(app, info);
        await gallery('surprise');
        await page.locator('#bk-srk-focus').selectOption('both');
        await expect(page.locator('#bk-srk-length')).toHaveValue('short');
        await expect(page.locator('#bk-srk-script option:checked')).toHaveText('Written as you play');
        await expect(page.locator(GALLERY)).toContainText('Writing can take several minutes. You can leave this page and come back.');
        await show('surprise');

        const jobs = '**/api/boxes-and-kitties/builds/*/job';
        let rejectLookup = true;
        await page.route(jobs, route => rejectLookup
            ? route.fulfill({ status: 503, json: { error: 'fixture_lookup_failed', message: 'Could not look up writing.' } })
            : route.continue());
        const writes = [];
        page.on('request', request => {
            if (request.method() === 'POST' && request.url().endsWith('/run')) writes.push(request.postDataJSON());
        });
        const gate = model.hold('scenes');
        await tap(page.locator(`${GALLERY} .bk-srp-draw`));
        await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-sealed', 'true');
        await expect(page.locator(BUILDER)).toContainText('Kamige Maker');
        const retry = page.locator(`${BUILDER} .bk-bld-primary`);
        await expect(retry).toHaveText('Retry');
        await expect(page.locator(`${BUILDER} .bk-bld-job-alert`)).toHaveText('Could not look up writing.');
        expect(writes).toEqual([]);
        await tap(retry);
        await expect(retry).toHaveText('Retry');
        await expect(retry).toBeEnabled();
        expect(writes).toEqual([]);
        rejectLookup = false;
        await tap(retry);
        await gate.reached();
        expect(writes).toEqual([expect.objectContaining({ action: 'write', finish: true })]);
        await show('surprise-writing');
        gate.release();
        await setupOpen(page);
        await show('surprise-ready');

        const [id] = fs.readdirSync(path.join(root, 'builds')).filter(name => fs.existsSync(path.join(root, 'builds', name, 'build.json')));
        const { parts } = stored(id);
        const routes = Object.entries(parts.bonds.value.people).filter(([npc]) => npc !== 'npc-gm-avatar');
        expect(routes.length).toBeGreaterThan(0);
        for (const [, person] of routes) expect(person.routeType).toBe(ROUTE_TYPE);
        const hidden = [parts.scenes.value.scenes.at(-1).title, parts.endings.value[0].title, parts.facts.value[0].text, parts.finale.value[0].text];
        const seen = async () => {
            const text = await page.locator(ROOT).innerText();
            return hidden.filter(words => words && text.includes(words));
        };
        expect(await seen()).toEqual([]);

        // An open setup comes back after a reload, so leave it first.
        await tap(page.locator(`${ROOT} .bk-back:visible`));
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await reload();
        await gallery('surprise');
        await expect(card(id)).toContainText(parts.premise.value.title);
        expect(await seen()).toEqual([]);
        await card(id).scrollIntoViewIfNeeded();
        await playAlone(card(id));
        await show('surprise-drawn');
        await tap(card(id).locator('[data-bk-build-keep]'));
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toContainText('Kept. Find it under Kept surprises and in Mine.');
        await expect(card(id).locator('[data-bk-build-keep]')).toHaveCount(0);
        await card(id).scrollIntoViewIfNeeded();
        await playAlone(card(id));
        await show('surprise-kept');

        await tap(card(id).locator('[data-bk-build-export-ask]'));
        await expect(card(id)).toContainText('The file is not sealed. Anybody who opens it in a text editor can read the whole story, with its secrets and endings.');
        await card(id).scrollIntoViewIfNeeded();
        await show('export-warning');
        await tap(card(id).getByRole('button', { name: 'Cancel' }));
        await expect(card(id).locator('[data-bk-build-export]')).toHaveCount(0);

        await tap(card(id).locator('[data-bk-build-open]'));
        await expect(card(id)).toContainText('The copy shows every scene, answer, route and ending. The sealed kamige and its Album stay as they are.');
        await card(id).scrollIntoViewIfNeeded();
        await show('open-copy');
        await tap(card(id).locator('[data-bk-build-unseal]'));
        await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-sealed', 'false');
        await show('opened-copy');
        await expect(page.locator(BUILDER)).not.toHaveAttribute('data-bk-build-id', id);
        const copy = await page.locator(BUILDER).evaluate(element => element.dataset.bkBuildId);
        expect(stored(copy).parts.finale.value).toEqual(parts.finale.value);
        expect(stored(id).sealed).toBe(true);
        expect(stored(id).parts).toEqual(parts);

        await tap(page.locator(`${BUILDER} .bk-bld-primary`));
        await expect(page.locator(BUILDER)).toBeHidden();
        await setupOpen(page);
        await tap(page.locator(`${ROOT} .bk-setup .bk-asset-studio-open`));
        await expect(page.locator(`${ROOT} .bk-ws-row`).first()).toBeVisible({ timeout: 30000 });
        await tap(page.locator(`${ROOT} .bk-ws-head .bk-back`));
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        const storyStep = page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="story"]`);
        await goToSetupStep(page, 'story', phone);
        await expect(storyStep).toHaveAttribute('aria-current', 'step');
        await expect(storyStep).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-scn-gallery [data-bk-scn-tab="mine"]`)).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-build-id="${copy}"]`)).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-scn-gallery .bk-scn-pick[aria-checked="true"]`)).toHaveCount(0);
        await begin();
        await tap(page.locator(`${ROOT} .bk-table-view .bk-back`).filter({ visible: true }).first());
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await reload();
        await gallery('surprise');
        await tap(card(id).locator('[data-bk-build-play]'));
        await setupOpen(page);
        await begin();
        await tap(page.locator(phone ? `${ROOT} .bk-tab[data-bk-tab='bonds']` : `${ROOT} .bk-bonds-switch-btn[data-bk-opens='bonds']`));
        await expect(page.locator(`${ROOT} .bk-bond-card:visible`).first()).toBeVisible();
        const [firstNpc] = routes[0];
        const pick = page.locator(`${ROOT} .bk-bond-pick[data-bk-hold="${firstNpc}"]`);
        if (phone && await pick.isVisible()) await tap(pick);
        const bond = page.locator(`${ROOT} .bk-bond-card:visible .bk-bond-who .bk-quiet`).filter({ hasText: ROUTE_TYPE }).first();
        await expect(bond).toHaveText(ROUTE_TYPE);
        await bond.scrollIntoViewIfNeeded();
        await expect(bond).toBeInViewport({ ratio: 1 });
        expect(await bond.evaluate(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const box = node.closest('.bk-bond-card').getBoundingClientRect();
            const lines = [...range.getClientRects()];
            return lines.length > 0 && lines.every(rect => rect.left >= box.left - 1 && rect.right <= box.right + 1
                && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1);
        })).toBe(true);
        await show('long-bond-label');
        expect(faults).toEqual([]);
    });
}
