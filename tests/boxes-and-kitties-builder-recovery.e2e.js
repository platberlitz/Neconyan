/* global window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, LIVE_SETTINGS, build, buildFile, gate, importBuild, openBuild, openTab, scripted } from './boxes-and-kitties-builder-e2e-fixture.js';

// A campaign build job outlives the screen (milestone M6a, plan 3.7) with a mocked provider: a request
// whose answer is lost is sent again under the same key and joins the same job; a reload mid-job finds
// the job and its progress again; Stop keeps what was written and 'Carry on' writes the rest; a failed
// part names the real reason on its card and 'Try again' writes it; after a server restart the build
// says so and 'Carry on' writes the rest.

test.describe.configure({ mode: 'serial' });

async function reopen(page, id) {
    await page.reload();
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    await openMode(page, 'setup');
    await expect(page.locator(BUILDER)).toBeVisible();
    await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-build-id', id);
}

async function tickets(page, id) {
    return (await (await page.request.get(`/api/boxes-and-kitties/generations?buildId=${id}`)).json()).generations;
}

for (const device of ['phone', 'desktop']) {
    test(`a build job survives a reload, Stop, Carry on and a failed part on ${device}`, async ({ app }, info) => {
        test.setTimeout(420000);
        const phone = device === 'phone';
        const hold = gate(['cast']);
        const answers = { facts: '' };
        app.provider.mode.reply = scripted({ answers, gate: hold }).reply;
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        await openMode(page);
        const title = `Lantern Road ${device}`;
        const made = await importBuild(page, buildFile(title));
        await openBuild(page, title, phone);
        const primary = page.locator(`${BUILDER} .bk-bld-primary`);
        const progress = page.locator(`${BUILDER} .bk-bld-progress`);
        const note = page.locator(`${BUILDER} .bk-bld-bar-note`).first();

        // Writing straight away: 'Ask me questions first' switched off.
        await page.locator(`${BUILDER} [data-bk-bld-field='askFirst']`).uncheck();
        await expect(primary).toHaveText('Write the campaign');

        // The first answer to the request is lost after the server took it: the same key joins the same job.
        let dropped = 0;
        await page.route('**/api/boxes-and-kitties/builds/*/run', async route => {
            if (dropped++) return route.continue();
            await route.fetch();
            return route.abort('connectionreset');
        });
        await press(page, primary, phone);
        await hold.reached();
        await expect(primary).toHaveText('Stop', { timeout: 30000 });
        expect(dropped).toBe(2);
        expect(await tickets(page, made.id)).toHaveLength(1);
        await page.unroute('**/api/boxes-and-kitties/builds/*/run');

        // A reload mid-job finds it again, with its progress.
        await reopen(page, made.id);
        await expect(primary).toHaveText('Stop', { timeout: 30000 });
        await expect(progress).toHaveText(/^Writing .*: \d+ of \d+ parts done$/);
        await expect(page.locator(`${BUILDER} .bk-bld-progress`)).toHaveAttribute('role', 'status');

        // Stop keeps what was written; 'Carry on' offers the rest.
        await press(page, primary, phone);
        await expect(primary).toHaveText('Carry on', { timeout: 30000 });
        await expect(note).toHaveText('Stopped. Everything already written stays.');
        const stopped = await build(page, made.id);
        expect(stopped.parts.core.status).toBe('drafted');
        expect(stopped.parts.cast.status).toBe('empty');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-stopped`);
        hold.release();
        await press(page, primary, phone);
        await expect(primary).toHaveText('Stop', { timeout: 30000 });
        await expect(primary).not.toHaveText('Stop', { timeout: 120000 });

        // The facts step failed: the card says why and 'Try again' writes it.
        await expect(page.locator(`${BUILDER} .bk-bld-job-alert`)).toHaveText(/^Writing .+ did not finish: .+\.$/);
        const after = await build(page, made.id);
        expect(after.parts.cast.status).toBe('drafted');
        expect(after.parts.facts.status).toBe('empty');
        await openTab(page, 'world', phone);
        const facts = page.locator(`${BUILDER} [data-bk-bld-card='facts']`);
        await expect(facts.locator('.bk-bld-card-state')).toHaveText(/^Not written: .+\.$/);
        await expect(facts.locator('.bk-bld-chip')).toHaveText('Empty');
        await facts.scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-failed`);
        delete answers.facts;
        await press(page, facts.locator('.bk-bld-retry'), phone);
        await expect(facts.locator('.bk-bld-chip')).toHaveText('Drafted', { timeout: 60000 });
        await expect(facts.locator('.bk-bld-card-state')).toBeHidden();
    });
}

test('after a server restart the build says so and carries on', async ({ app }) => {
    test.setTimeout(300000);
    const hold = gate(['cast']);
    app.provider.mode.reply = scripted({ gate: hold }).reply;
    const { page } = await openAccount(app, { phone: false, activeConnection: true, configureSettings: LIVE_SETTINGS });
    await openMode(page);
    const title = 'Restart Road';
    const made = await importBuild(page, buildFile(title));
    await openBuild(page, title, false);
    const primary = page.locator(`${BUILDER} .bk-bld-primary`);
    await page.locator(`${BUILDER} [data-bk-bld-field='askFirst']`).uncheck();
    await press(page, primary, false);
    await hold.reached();
    await app.restart();
    await page.goto(page.url());
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    // The killed process leaves the app's own crash report notice; dismiss it as a player would.
    await page.locator('#neconyan-crash-notice [data-crash-action="dismiss"]').click();
    await openMode(page, 'setup');
    hold.release();
    await expect(page.locator(BUILDER)).toBeVisible();
    await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-build-id', made.id);
    await expect(primary).toHaveText('Carry on', { timeout: 30000 });
    await expect(page.locator(`${BUILDER} .bk-bld-bar-note`).first()).toHaveText('The server restarted while writing. What was finished is kept.');
    expect((await build(page, made.id)).parts.core.status).toBe('drafted');
    await press(page, primary, false);
    await expect(primary).toHaveText('Stop', { timeout: 30000 });
    await expect(primary).toHaveText('Play', { timeout: 120000 });
    const done = await build(page, made.id);
    expect(Object.values(done.parts).filter(record => record.status === 'empty')).toEqual([]);
});
