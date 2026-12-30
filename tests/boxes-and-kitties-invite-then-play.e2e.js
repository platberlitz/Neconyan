/* global window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { createCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { castSelectionPath, draftDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { LIVE_SETTINGS, buildFile, importBuild } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, goToChoice, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, openMode, openSetupExtra, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { script } from './boxes-and-kitties-kamige-maker-model.js';

// Characters invited in Setup, and then Play on a finished story in step 1: they stay, beside the
// people the story brings itself, all the way into the game.

const GALLERY = `${ROOT} .bk-scn-gallery`;
const DRAWER = `${ROOT} details[data-bk-setup-extra="cast"]`;
const NAMES = { 'hazel.png': 'Hazel Thorne', 'mira.png': 'Mira Vale', 'jade.png': 'Jade Okafor' };

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    async function start(app, info) {
        const model = script();
        const prompts = [];
        app.provider.mode.reply = body => {
            prompts.push(JSON.stringify(body.messages));
            return model.reply(body);
        };
        const characters = path.join(app.dataRoot, 'default-user', 'characters');
        for (const [file, name] of Object.entries(NAMES)) {
            fs.writeFileSync(path.join(characters, file), makeCharacterPng({ name, description: `${name} keeps a record of favours.`, personality: 'Dry and loyal.' }));
        }
        // Mira has sprites as well as a card picture.
        fs.mkdirSync(path.join(characters, 'Mira Vale'), { recursive: true });
        fs.copyFileSync(path.join(characters, 'mira.png'), path.join(characters, 'Mira Vale', 'neutral.png'));
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        const root = featureRoot(path.join(app.dataRoot, 'default-user'));
        const tap = target => press(page, target, phone);
        const row = key => page.locator(`${DRAWER} [data-cast-key="${key}"]`);
        async function pressPlay(id) {
            await goToSetupStep(page, 'story', phone);
            await tap(page.locator(`${GALLERY} [data-bk-scn-tab="mine"]`));
            const card = page.locator(`${GALLERY} .bk-scn-card[data-build-id="${id}"]:visible`);
            await card.scrollIntoViewIfNeeded();
            await tap(card.locator('[data-bk-build-play]'));
        }
        return {
            page, root, prompts, tap, row,
            async show(name) {
                await settle(page);
                expect(await layoutProblems(page), name).toEqual([]);
                await screenshot(page, info, `invited-${name}-${size}`);
            },
            async reload() {
                await page.reload();
                await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 90000 });
                await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
            },
            async gallery(tab, open = openKamige) {
                await open(page);
                await tap(page.locator(`${ROOT} .bk-new-game`));
                await tap(page.locator(`${GALLERY} [data-bk-scn-tab="${tab}"]`));
            },
            async invite(key, role) {
                await goToSetupStep(page, 'character', phone);
                await openSetupExtra(page, 'cast', phone);
                await expect(row(key).locator('.bk-cast-picker-name')).not.toContainText(key);
                await tap(row(key).locator('.bk-cast-picker-option'));
                await expect(row(key).locator('input')).toBeChecked();
                const toggle = row(key).locator('.bk-cast-role-toggle');
                if (await toggle.textContent() !== role) await tap(toggle);
                await expect(toggle).toHaveText(role);
            },
            pressPlay,
            async play(id) {
                await pressPlay(id);
                await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="gm"]`)).toHaveAttribute('aria-current', 'step', { timeout: 30000 });
            },
            async terms(words) {
                await goToSetupStep(page, 'terms', phone);
                const line = page.locator(`${ROOT} [data-bk-setup-step-panel="terms"]`).getByText('Invited library cast:');
                await expect(line).toContainText(words);
                await line.scrollIntoViewIfNeeded();
            },
            async begin() {
                await goToSetupStep(page, 'character', phone);
                await page.locator('#bk-setup-name').fill('Pip');
                await goToSetupStep(page, 'terms', phone);
                await tap(page.locator('#bk-setup-accept'));
                await tap(page.locator(`${ROOT} .bk-begin`));
                await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
                await settled(page);
                await closeStageCard(page, phone);
            },
            /** The people Journal > Cast lists as invited. */
            async journal(...names) {
                if (phone) await tap(page.locator(`${ROOT} .bk-tab[data-bk-tab="journal"]`));
                await tap(page.locator(`${ROOT} [data-bk-log-tab="cast"]:visible`));
                const section = page.locator(`${ROOT} .bk-invited-cast-section`);
                await expect(section).toContainText(`Invited cast (${names.length})`);
                for (const name of names) await expect(section).toContainText(name);
                await section.scrollIntoViewIfNeeded();
            },
        };
    }

    test(`Play and Surprise wait for a failed invitation to save on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const { gallery, page, play, pressPlay, root, row, tap, terms } = await start(app, info);
        const { body } = await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false });
        const message = 'Could not save this invitation. Try again.';
        const route = '**/api/boxes-and-kitties/cast-selections/*';
        const rejectCast = request => request.request().method() === 'PUT'
            ? request.fulfill({ status: 503, json: { error: 'fixture_cast_save_failed', message } })
            : request.continue();
        const blockedWrites = [];
        page.on('request', request => {
            if (request.method() === 'POST' && /\/boxes-and-kitties\/(?:builds|drafts)$/.test(new URL(request.url()).pathname)) {
                blockedWrites.push(request.url());
            }
        });

        await gallery('mine');
        await goToSetupStep(page, 'character', phone);
        await openSetupExtra(page, 'cast', phone);
        await page.route(route, rejectCast);
        await tap(row('hazel.png').locator('.bk-cast-picker-option'));
        const retry = page.locator(DRAWER).getByRole('button', { name: 'Retry', exact: true });
        await expect(retry).toBeEnabled();
        await expect(page.locator(`${DRAWER} .bk-cast-picker-feedback`)).toHaveText(message);

        await pressPlay(body.build.id);
        const status = page.locator(`${GALLERY} .bk-scn-status`);
        await expect(status).toHaveText(message);
        await expect(status).toBeInViewport();
        await tap(page.locator(`${GALLERY} [data-bk-scn-tab="surprise"]`));
        await tap(page.locator(`${GALLERY} .bk-srp-draw`));
        await expect(status).toHaveText(message);
        await expect(status).toBeInViewport();
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="story"]`)).toHaveAttribute('aria-current', 'step');
        expect(blockedWrites).toEqual([]);

        await page.unroute(route, rejectCast);
        await goToSetupStep(page, 'character', phone);
        await openSetupExtra(page, 'cast', phone);
        await tap(retry);
        await expect(row('hazel.png').locator('input')).toBeChecked();
        await play(body.build.id);
        await terms('1 character');
    });

    test(`retries failed Setup reads before Play or Begin on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const { gallery, invite, page, play, reload, root, row, tap, terms } = await start(app, info);
        const { body } = await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false });
        await gallery('mine');
        await play(body.build.id);
        await invite('hazel.png', 'Main character');
        await page.locator('#bk-setup-name').fill('Pip of the Workroom');

        let unavailable = 'cast-selections';
        for (const endpoint of ['cast-selections', 'drafts']) {
            await page.route(`**/api/boxes-and-kitties/${endpoint}/*`, route => unavailable === endpoint && route.request().method() === 'GET'
                ? route.fulfill({ status: 503, json: { error: 'fixture_setup_read_failed', message: `Could not read ${endpoint}.` } })
                : route.continue());
        }
        const retry = page.locator(`${ROOT} .bk-retry`);
        const blocked = async endpoint => {
            await expect(page.locator(`${ROOT} .bk-problem`)).toContainText(`Could not read ${endpoint}.`);
            await expect(retry).toBeEnabled();
            await expect(page.locator(`${ROOT} [data-bk-build-play], ${ROOT} .bk-begin`)).toHaveCount(0);
            await expect(page).toHaveURL(/bkSetup=new/);
        };
        await reload();
        await blocked('cast-selections');
        await reload();
        await blocked('cast-selections');
        unavailable = 'drafts';
        await tap(retry);
        await blocked('drafts');
        unavailable = '';
        await tap(retry);
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="character"]`)).toHaveAttribute('aria-current', 'step');
        await expect(page.locator('#bk-setup-name')).toHaveValue('Pip of the Workroom');
        await expect(row('hazel.png').locator('input')).toBeChecked();
        await expect(row('hazel.png').locator('.bk-cast-role-toggle')).toHaveText('Main character');
        await terms('1 character (1 main from turn 1, 0 guests');
        await expect(page.locator(`${ROOT} .bk-begin`)).toBeVisible();
    });

    for (const missing of ['cast', 'draft']) {
        test(`reopens Setup when the saved ${missing} is gone on ${size}`, async ({ app }, info) => {
            test.setTimeout(180000);
            const { gallery, invite, page, play, reload, root, row } = await start(app, info);
            const { body } = await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false });
            await gallery('mine');
            await play(body.build.id);
            await invite('hazel.png', 'Main character');
            await page.locator('#bk-setup-name').fill('Pip of the Workroom');

            const setup = page.locator(`${ROOT} .bk-setup`);
            const read = () => setup.evaluate(node => node.bkReadSetup());
            const before = await read();
            expect(before.castId).toBeTruthy();
            expect(before.draftId).toBeTruthy();
            const castGone = missing === 'cast';
            const endpoint = castGone ? `cast-selections/${before.castId}` : `drafts/${before.draftId}`;
            fs.unlinkSync(castGone ? castSelectionPath(root, before.castId) : path.join(draftDir(root, before.draftId), 'draft.json'));
            const missingRead = page.waitForResponse(response => response.status() === 404 && response.url().endsWith(`/api/boxes-and-kitties/${endpoint}`));
            await reload();
            expect(await (await missingRead).json()).toMatchObject({ error: castGone ? 'unknown_cast_selection' : 'unknown_draft' });

            const notice = setup.locator('.bk-setup-recovery');
            await expect(notice).toHaveCount(1);
            await expect(notice).toHaveText(castGone
                ? 'Your saved invitations are gone. You can invite those characters again.'
                : 'Your saved story setup has expired. You can choose the story again.');
            await expect(notice).toBeVisible();
            await expect(page.locator(`${ROOT} .bk-retry`)).toHaveCount(0);
            await expect(page.locator('#bk-setup-name')).toHaveValue('Pip of the Workroom');
            const hazel = row('hazel.png');
            await expect(hazel.locator('input')).toBeAttached();
            if (castGone) await expect(hazel.locator('input')).not.toBeChecked();
            else {
                await expect(hazel.locator('input')).toBeChecked();
                await expect(hazel.locator('.bk-cast-role-toggle')).toHaveText('Main character');
            }
            const after = await read();
            expect(after.castId).toBe(castGone ? undefined : before.castId);
            expect(after.draftId).toBe(castGone ? before.draftId : undefined);
            expect(await page.evaluate(() => window.sessionStorage.getItem('bk-setup:kamige:new'))).toBeNull();
            await reload();
            await expect(page.locator('#bk-setup-name')).toHaveValue('Pip of the Workroom');
            await expect(notice).toHaveCount(0);
        });
    }

    test(`takes a character invited before Play on a finished surprise into the game on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { begin, gallery, invite, journal, page, play, prompts, reload, root, row, show, tap, terms } = await start(app, info);
        await gallery('surprise');
        await tap(page.locator(`${GALLERY} .bk-srp-draw`));
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="gm"]`)).toHaveAttribute('aria-current', 'step', { timeout: 90000 });
        const [id] = fs.readdirSync(path.join(root, 'builds')).filter(name => fs.existsSync(path.join(root, 'builds', name, 'build.json')));

        // Reloading returns directly to setup. Leaving it clears that return link.
        await reload();
        await expect(page.locator(`${ROOT}[data-bk-view="setup"] .bk-wizard-step[data-bk-setup-step="gm"]`)).toHaveAttribute('aria-current', 'step', { timeout: 30000 });
        await show('setup-after-reload');
        await tap(page.locator(`${ROOT} .bk-back:visible`));
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await expect(page).not.toHaveURL(/bkSetup=/);

        // A ready story is picked, she is invited, and then the finished surprise is played.
        await tap(page.locator(`${ROOT} .bk-new-game`));
        await tap(page.locator(`${GALLERY} button`).filter({ hasText: 'Kneading You' }).first());
        await invite('hazel.png', 'Main character');
        await page.locator('#bk-setup-name').fill('Pip of the Workroom');
        await reload();
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="character"]`)).toHaveAttribute('aria-current', 'step', { timeout: 30000 });
        await expect(page.locator('#bk-setup-name')).toHaveValue('Pip of the Workroom');
        await expect(row('hazel.png').locator('input')).toBeChecked();
        await expect(row('hazel.png').locator('.bk-cast-role-toggle')).toHaveText('Main character');
        await show('surprise-1-invited');
        await terms('1 character (1 main from turn 1, 0 guests');
        await goToSetupStep(page, 'story', phone);
        await tap(page.locator(`${GALLERY} button`).filter({ hasText: 'Twelve for Supper' }).first());
        await terms('1 character (1 main from turn 1, 0 guests');
        await play(id);
        await terms('1 character (1 main from turn 1, 0 guests');
        await show('surprise-2-terms');
        await goToSetupStep(page, 'character', phone);
        await expect(row('hazel.png').locator('input')).toBeChecked();
        await expect(page.locator(`${DRAWER} .bk-setup-cast-badge`)).toHaveText('1 selected');

        await begin();
        expect(prompts.at(-1)).toContain('Hazel Thorne');
        await goToChoicesPage(page, phone);
        const talk = page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: /Talk to Hazel/, includeHidden: true });
        await goToChoice(page, talk, phone);
        await talk.scrollIntoViewIfNeeded();
        await show('surprise-3-talk');
        await tap(talk);
        await settled(page);
        await goToChoicesPage(page, phone);
        const active = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
        const line = active.locator('.bk-talk-lines .bk-plaque').first();
        await expect(line).toBeVisible();
        const sent = prompts.length;
        await tap(line);
        await expect.poll(() => prompts.length, { timeout: 30000 }).toBeGreaterThan(sent);
        await settled(page);
        expect(prompts.slice(sent).join('\n')).toContain('Hazel Thorne');
        if (phone) {
            await expect(active).toHaveAttribute('data-bk-page-kind', 'talk');
            await expect(page.locator(`${ROOT} .bk-more-below:visible`)).toHaveCount(0);
            await expect.poll(() => active.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
        }
        await show('surprise-4-talking');
        if (phone) {
            await goToChoicesPage(page, phone);
            await expect(line).toBeEnabled();
            await expect.poll(() => active.evaluate(node => {
                const last = node.querySelector('.bk-talk-lines .bk-plaque:last-child');
                return last?.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom;
            })).toBeLessThanOrEqual(1);
            await expect(page.locator(`${ROOT} .bk-more-below:visible`)).toHaveCount(0);
            await show('surprise-4-next-choices');
            const leave = page.locator(`${ROOT} .bk-talk-leave`);
            await goToChoice(page, leave, phone);
            await tap(page.getByRole('button', { name: 'Back to the Hall' }));
            await tap(page.getByRole('button', { name: /^Continue / }).first());
            await settled(page);
            await closeStageCard(page, phone);
            await goToChoice(page, leave, phone);
            await expect(leave).toBeEnabled();
        }
        await journal('Hazel Thorne');
        await show('surprise-5-journal');
    });

    test(`joins them to the people a kamige brings itself, on every Play, on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const setup = await start(app, info);
        const { begin, gallery, invite, journal, page, root, row, show, tap, terms } = setup;
        const { body } = await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false });
        const { id } = body.build;
        const items = ['mira.png', 'jade.png'].map(key => ({ key, name: NAMES[key], role: 'starter' }));
        const { id: list, revision, manifestHash } = createCastSelection(root, { items });
        await updateBuild(root, id, {}, build => ({ ...build, setup: { ...build.setup, castSelection: { id: list, revision, manifestHash } } }));

        // Three do not fit: Play says so, and she is still invited.
        await gallery('mine');
        await invite('hazel.png', 'Main character');
        await setup.pressPlay(id);
        const refusal = page.locator(ROOT).getByText(/^A kamige has room for two invited characters, counting anybody it brings itself\./);
        await expect(refusal).toBeVisible({ timeout: 30000 });
        await refusal.scrollIntoViewIfNeeded();
        await show('kamige-1-refused');
        await goToSetupStep(page, 'character', phone);
        await expect(row('hazel.png').locator('input')).toBeChecked();
        await tap(row('hazel.png').locator('.bk-cast-picker-option'));
        await expect(row('hazel.png').locator('input')).not.toBeChecked();
        await setup.play(id);
        await terms('2 characters (2 main from turn 1, 0 guests');

        // Mira makes room for her, and does not come back.
        await goToSetupStep(page, 'character', phone);
        await tap(row('mira.png').locator('.bk-cast-picker-option'));
        await expect(row('mira.png').locator('input')).not.toBeChecked();
        await invite('hazel.png', 'Main character');
        await tap(row('jade.png').locator('.bk-cast-role-toggle'));
        await expect(row('jade.png').locator('.bk-cast-role-toggle')).toHaveText('Guest');
        for (let again = 0; again < 2; again += 1) {
            await setup.play(id);
            await terms('2 characters (1 main from turn 1, 1 guest');
        }
        await show('kamige-2-played-again');
        await goToSetupStep(page, 'character', phone);
        await expect(row('jade.png').locator('.bk-cast-role-toggle')).toHaveText('Guest');
        await expect(row('mira.png').locator('input')).not.toBeChecked();
        await show('kamige-3-list');
        await begin();
        await journal('Hazel Thorne', 'Jade Okafor');
        await expect(page.locator(`${ROOT} [data-bk-log-page="cast"]:visible`)).toContainText('Jade Okafor');
        await expect(page.locator(`${ROOT} [data-bk-log-page="cast"]:visible`)).not.toContainText('Mira Vale');
        await show('kamige-4-journal');
    });

    test(`keeps them for a finished campaign too, on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { begin, gallery, invite, journal, page, play, reload, show, terms } = await start(app, info);
        await openMode(page);
        const { id } = await importBuild(page, buildFile('The Lantern Road', { complete: true }));
        await reload();
        await gallery('mine', openMode);
        await invite('hazel.png', 'Main character');
        await invite('mira.png', 'Guest');
        await play(id);
        await terms('2 characters (1 main from turn 1, 1 guest');
        await show('campaign-1-terms');
        await begin();
        await journal('Hazel Thorne', 'Mira Vale');
        await show('campaign-2-journal');
    });

    test(`keeps the same guest edits across two stories on ${size}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const { gallery, page, play, pressPlay, root, row, show, tap } = await start(app, info);
        const ids = [];
        for (const scenarioId of ['twelve-for-supper', 'kneading-you']) {
            const { body } = await createBuild(root, { kind: 'kamige', scenarioId, sealed: false });
            const selection = createCastSelection(root, { items: [{ key: 'hazel.png', name: NAMES['hazel.png'], role: 'starter' }] });
            const { id, revision, manifestHash } = selection;
            await updateBuild(root, body.build.id, {}, build => ({ ...build, setup: { ...build.setup, castSelection: { id, revision, manifestHash } } }));
            ids.push(body.build.id);
        }
        const [first, second] = ids;
        await gallery('mine');
        await play(first);
        async function hazel() {
            await goToSetupStep(page, 'character', phone);
            await openSetupExtra(page, 'cast', phone);
            return row('hazel.png');
        }
        const guest = (await hazel()).locator('.bk-cast-role-toggle');
        await expect(guest).toHaveText('Main character');
        let rejectCastWrite;
        const writeHeld = new Promise(resolve => { rejectCastWrite = resolve; });
        await page.route('**/api/boxes-and-kitties/cast-selections/*', async route => {
            if (route.request().method() !== 'PUT') return route.fallback();
            await writeHeld;
            await route.fulfill({ status: 503, json: { message: 'The test character write failed.' } });
        });
        const writing = page.waitForRequest(request => request.method() === 'PUT' && request.url().includes('/cast-selections/'));
        try {
            await tap(guest);
            await writing;
            await pressPlay(second);
        } finally {
            rejectCastWrite();
        }
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toHaveText('The test character write failed.');
        await page.unroute('**/api/boxes-and-kitties/cast-selections/*');
        await hazel();
        await expect(guest).toHaveText('Main character');
        await tap(page.locator(DRAWER).getByRole('button', { name: 'Retry', exact: true }));
        await expect(guest).toHaveText('Guest');
        for (const id of [second, first]) {
            await play(id);
            await hazel();
            await expect(guest).toHaveText('Guest');
        }
        const selected = (await hazel()).locator('input');
        await tap(row('hazel.png').locator('.bk-cast-picker-option'));
        await expect(selected).not.toBeChecked();
        for (const id of [second, first]) {
            await play(id);
            await hazel();
            await expect(selected).not.toBeChecked();
        }
        await goToSetupStep(page, 'story', phone);
        await tap(page.locator(`${GALLERY} [data-bk-scn-tab="surprise"]`));
        await tap(page.locator(`${GALLERY} .bk-srp-draw`));
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="gm"]`)).toHaveAttribute('aria-current', 'step', { timeout: 90000 });
        await hazel();
        await expect(selected).not.toBeChecked();
        await show('removed-shared-guest');
    });
}
