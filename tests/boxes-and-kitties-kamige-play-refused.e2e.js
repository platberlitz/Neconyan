import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { emptyPartValue } from '../src/boxes-and-kitties/builder/model.js';
import { updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { LIVE_SETTINGS, buildFile, importBuild } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { script } from './boxes-and-kitties-kamige-maker-model.js';

// Play starts the story, or says why not and what to do next. It is never silent: not after writing
// that did not finish, a change on another screen, Reload, a sealed fault or a dropped request.

test.describe.configure({ mode: 'serial' });

const BUILDER = `${ROOT} .bk-bld`;
const GALLERY = `${ROOT} .bk-scn-gallery`;

for (const size of ['phone', 'desktop']) {
    test(`Play on a surprise that was not finished says why and goes on on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = size === 'phone';
        const model = script();
        let broken = true;
        app.provider.mode.reply = body => (broken && JSON.stringify(body).includes('kamige build: finale.')
            ? { choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] }
            : model.reply(body));
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        const faults = [];
        page.on('pageerror', error => faults.push(String(error?.message || error)));
        const tap = target => press(page, target, phone);
        const surprises = async () => {
            await openKamige(page);
            await tap(page.locator(`${ROOT} .bk-new-game`));
            await tap(page.locator(`${GALLERY} [data-bk-scn-tab="surprise"]`));
        };
        const primary = page.locator(`${BUILDER} .bk-bld-primary`);
        const alert = page.locator(`${BUILDER} .bk-bld-job-alert`);
        const rest = page.locator(`${BUILDER} .bk-bld-rest`);

        await surprises();
        await tap(page.locator(`${GALLERY} .bk-srp-draw`));
        await expect(alert).toContainText('did not finish', { timeout: 90000 });
        await expect(primary).toHaveText('Play');
        const id = await page.locator(BUILDER).getAttribute('data-bk-build-id');
        const file = path.join(featureRoot(path.join(app.dataRoot, 'default-user')), 'builds', id, 'build.json');
        const stored = () => JSON.parse(fs.readFileSync(file, 'utf8'));
        const before = stored().parts;

        // Back in the gallery, Play on the card opens the Maker with the reason and the way on.
        await tap(page.locator(`${BUILDER} .bk-bld-back`));
        const address = `**/api/boxes-and-kitties/builds/${id}/job`;
        let running = true;
        const earlier = { jobId: 'earlier-review', operationId: 'earlier-review', run: { action: 'review' } };
        const previousJob = route => route.fulfill({ json: {
            job: running ? { jobId: earlier.jobId, action: 'review' } : null,
            generations: [{ ...earlier, status: running ? 'running' : 'completed' }],
        } });
        await page.route(address, previousJob);
        const finishRequests = [];
        page.on('request', request => {
            if (request.url().endsWith(`/builds/${id}/run`) && request.postDataJSON()?.finish) finishRequests.push(request);
        });
        const jobRead = page.waitForResponse(answer => answer.url().endsWith(`/builds/${id}/job`));
        await tap(page.locator(`${GALLERY} .bk-scn-card[data-build-id="${id}"]:visible [data-bk-build-play]`));
        await (await jobRead).finished();
        await settle(page);
        await expect(rest).toBeVisible();
        await expect(rest).toBeInViewport({ ratio: 1 });
        await expect(rest).toBeFocused();
        await expect(alert).toContainText('This kamige still needs the finale before it can be played.');
        await expect(alert).toBeInViewport({ ratio: 1 });
        await expect(primary).toHaveAttribute('data-bk-mode', 'stop');
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `play-refused-${size}`);

        // The offer writes the missing part only, then the story opens by itself.
        broken = false;
        await tap(rest);
        expect(finishRequests).toHaveLength(0);
        running = false;
        const finishRequest = await page.waitForRequest(request => request.url().endsWith(`/builds/${id}/run`) && request.postDataJSON()?.finish);
        await page.unroute(address, previousJob);
        expect(finishRequest.postDataJSON()).toMatchObject({ action: 'write', finish: true });
        const step = page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="gm"]`);
        await expect(step).toHaveAttribute('aria-current', 'step', { timeout: 90000 });
        await expect(step).toBeVisible();
        await expect(page.locator(BUILDER)).toHaveCount(0);
        await screenshot(page, info, `play-goes-on-${size}`);
        expect(stored().parts.finale.value.length).toBeGreaterThan(0);
        expect(stored().parts.scenes.value).toEqual(before.scenes.value);
        expect(finishRequests).toHaveLength(1);
        expect(faults).toEqual([]);
    });

    test(`Stop drops a queued Write the rest and play on ${size}`, async ({ app }) => {
        test.setTimeout(180000);
        const phone = size === 'phone';
        const model = script();
        app.provider.mode.reply = model.reply;
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        const tap = target => press(page, target, phone);
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const { id } = (await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false })).body.build;
        await updateBuild(root, id, {}, build => {
            build.parts.finale = { ...build.parts.finale, value: emptyPartValue('finale', 'kamige'), status: 'empty' };
            return build;
        });

        let status = 'running';
        let connectionLost = false;
        const earlier = { jobId: 'earlier-review', operationId: 'earlier-review', run: { action: 'review' } };
        await page.route(`**/api/boxes-and-kitties/builds/${id}/job`, route => connectionLost ? route.abort() : route.fulfill({ json: {
            job: status === 'running' ? { jobId: earlier.jobId, action: 'review' } : null,
            generations: [{ ...earlier, status, retryable: true }],
        } }));
        await page.route(`**/api/boxes-and-kitties/builds/${id}`, route => connectionLost ? route.abort() : route.continue());
        await page.route(`**/api/boxes-and-kitties/generations/${earlier.operationId}/stop`, route => {
            // Lose subsequent reads on phone, and exercise completion winning the race on desktop.
            status = phone ? 'cancelled' : 'completed';
            connectionLost = phone;
            return route.fulfill({ json: { generation: { ...earlier, status, retryable: phone } } });
        });
        const writes = [];
        page.on('request', request => {
            if (request.method() === 'POST' && request.url().endsWith(`/builds/${id}/run`)) writes.push(request.postDataJSON());
        });

        await openKamige(page);
        await tap(page.locator(`${ROOT} .bk-new-game`));
        await tap(page.locator(`${GALLERY} [data-bk-scn-tab="mine"]`));
        await tap(page.locator(`${GALLERY} .bk-scn-card[data-build-id="${id}"]:visible [data-bk-build-play]`));
        const primary = page.locator(`${BUILDER} .bk-bld-primary`);
        await expect(primary).toHaveText('Stop');
        await tap(page.locator(`${BUILDER} .bk-bld-rest`));
        expect(writes).toEqual([]);
        const stopped = page.waitForResponse(response => response.url().endsWith(`/generations/${earlier.operationId}/stop`));
        await tap(primary);
        expect((await stopped).ok()).toBe(true);
        await expect(primary).not.toHaveText('Stop');
        await expect(primary).toBeEnabled();
        if (phone) await expect(page.locator(BUILDER).getByText('Stopped. Everything already written stays.')).toBeVisible();
        expect(writes).toEqual([]);
        expect(model.seen).toEqual([]);
    });

    for (const kind of ['kamige', 'campaign']) {
        test(`Play on a ${kind} changed on another screen says so, and starts it after Reload on ${size}`, async ({ app }, info) => {
            test.setTimeout(180000);
            const phone = size === 'phone';
            const { account, page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
            const tap = target => press(page, target, phone);
            const open = kind === 'kamige' ? openKamige : openMode;
            await open(page);
            const { id } = kind === 'kamige'
                ? (await createBuild(featureRoot(path.join(app.dataRoot, 'default-user')), { kind, scenarioId: 'twelve-for-supper', sealed: false })).body.build
                : await importBuild(page, buildFile('The Lantern Road', { complete: true }));
            await tap(page.locator(`${ROOT} .bk-new-game`));
            await tap(page.locator(`${GALLERY} [data-bk-scn-tab="mine"]`));
            await tap(page.locator(`${GALLERY} .bk-scn-card[data-build-id="${id}"]:visible [data-bk-build-edit]`));
            const primary = page.locator(`${BUILDER} .bk-bld-primary`);
            await expect(primary).toHaveText('Play');

            const address = `/api/boxes-and-kitties/builds/${id}`;
            const { build } = await (await page.request.get(address)).json();
            const elsewhere = await page.request.put(address, {
                headers: account.headers, data: { revision: build.revision, saveId: 'elsewhere', brief: { ...build.brief, text: 'Changed elsewhere.' } },
            });
            expect(elsewhere.ok(), await elsewhere.text()).toBe(true);
            const brief = page.locator(`${BUILDER} .bk-bld-panel textarea`).first();
            await brief.fill('Changed here.');
            const reload = page.locator(`${BUILDER} .bk-bld-reload`);
            await expect(reload).toBeVisible({ timeout: 15000 });
            await brief.blur();
            await tap(primary);
            const alert = page.locator(`${BUILDER} .bk-bld-job-alert`);
            await expect(alert).toHaveText('This build changed on another screen. Reload it and try again.');
            await expect(alert).toBeInViewport({ ratio: 1 });
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `play-changed-${kind}-${size}`);

            await tap(reload);
            await expect(brief).toHaveValue('Changed elsewhere.');
            await expect(primary).toHaveText('Play');
            await tap(primary);
            const step = page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="gm"]`);
            await expect(step).toHaveAttribute('aria-current', 'step', { timeout: 30000 });
            await expect(step).toBeVisible();
            await expect(page.locator(BUILDER)).toHaveCount(0);
            await screenshot(page, info, `play-reloaded-${kind}-${size}`);
        });
    }

    test(`Play on a card that cannot start says why in view on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = size === 'phone';
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        // A list long enough to put its last line off the screen.
        const ids = [];
        for (let at = 0; at < 6; at += 1) ids.push((await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: true })).body.build.id);
        const file = path.join(root, 'builds', ids[5], 'build.json');
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        const { parts } = saved.data ?? saved;
        parts.endings.value[0].when = { all: [{ fact: 'fact-that-gives-it-away', op: 'known' }] };
        fs.writeFileSync(file, JSON.stringify(saved));

        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${GALLERY} [data-bk-scn-tab="mine"]`), phone);
        const play = id => press(page, page.locator(`${GALLERY} .bk-scn-card[data-build-id="${id}"]:visible [data-bk-build-play]`), phone);
        const status = page.locator(`${GALLERY} .bk-scn-status`);
        await play(ids[5]);
        await expect(status).toContainText('This sealed kamige cannot be played as it is.');
        await expect(status).not.toContainText('fact-that-gives-it-away');
        await expect(status).toBeInViewport({ ratio: 1 });
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `play-sealed-fault-${size}`);

        await page.route('**/api/boxes-and-kitties/drafts', route => route.abort());
        await play(ids[0]);
        await expect(status).toHaveText('That kamige could not be played. Try again.', { timeout: 30000 });
        await expect(status).toBeInViewport({ ratio: 1 });
        await screenshot(page, info, `play-dropped-${size}`);
    });
}
