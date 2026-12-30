/* global document, localStorage, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, contrastProblems, layoutProblems, openAccount, openBuilderTab as openTab, openMode, press, screenshot, settle, useAccent, useStyle, useTheme } from './boxes-and-kitties-e2e-helpers.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

// The Campaign Builder by hand (milestone M4): 'Build a campaign' and 'Build out' open the builder,
// every part can be typed, saves itself and comes back after a reload; build cards in Mine show
// their progress and can be duplicated, exported, imported and deleted; typing that never reached
// the account is offered back on the next visit; Simple Mode trims the bar. No model is called.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;
const BUILDER = `${ROOT} .bk-bld`;
const MINT = 'rgba(110,231,183,1)';
const PLUM = 'rgba(126,34,206,1)';

async function openMine(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    // Bundled keeps its original toolbar: 'Build a campaign' belongs to Mine.
    await expect(page.locator(`${GALLERY} .bk-scn-build`)).toBeHidden();
    await press(page, page.locator(`${GALLERY} [data-bk-scn-tab='mine']`), phone);
}

// Four card actions sit in two rows of two equal halves, each a 44 px target. A build card leads with
// 'Play' across the whole row (milestone M8), above the same four, and gives 'Make a kamige from this'
// a whole row between them.
async function actionGrid(card, { play = false } = {}) {
    const all = await card.locator('.bk-scn-actions > *').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(box => ({ x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) })));
    expect(all).toHaveLength(play ? 6 : 4);
    const boxes = play ? all.filter((_, index) => index !== 0 && index !== 3) : all;
    if (play) {
        expect(all[0].y).toBeLessThan(Math.min(...boxes.map(box => box.y)));
        for (const whole of [all[0], all[3]]) {
            expect(whole.w).toBeGreaterThan(boxes[0].w * 2 - 1);
            expect(whole.h).toBeGreaterThanOrEqual(44);
        }
        expect(all.filter(box => box.y === all[3].y)).toHaveLength(1);
    }
    expect(boxes).toHaveLength(4);
    expect(new Set(boxes.map(box => box.y)).size).toBe(2);
    expect(Math.max(...boxes.map(box => box.w)) - Math.min(...boxes.map(box => box.w))).toBeLessThanOrEqual(1);
    for (const box of boxes) expect(box.h).toBeGreaterThanOrEqual(44);
}

async function saved(page) {
    // A refused save names its reason in the alert line; show it when this fails.
    await expect.poll(async () => [await page.locator(`${BUILDER} .bk-bld-save`).textContent(), await page.locator(`${BUILDER} .bk-bld-alert`).textContent()].join(' | '), { timeout: 15000 }).toBe('Saved | ');
}

async function openCard(page, id, phone) {
    const card = page.locator(`${BUILDER} [data-bk-bld-card='${id}']`);
    const opener = card.locator('.bk-bld-open');
    if (await opener.getAttribute('aria-expanded') !== 'true') await press(page, opener, phone);
    await expect(opener).toHaveAttribute('aria-expanded', 'true');
    return page.locator(`${BUILDER} #bk-bld-edit-${id}`);
}

// In Simple Mode the primary button is the bar's only one: the bar's full width on a phone, 16rem wide on desktop.
async function primaryAlone(page, phone) {
    const [bar, alone] = await Promise.all([page.locator(`${BUILDER} .bk-bld-bar-buttons`).boundingBox(), page.locator(`${BUILDER} .bk-bld-primary`).boundingBox()]);
    return phone ? Math.abs(alone.width - bar.width) <= 1 : alone.width > 0;
}

function buildCard(page, title) {
    const exact = new RegExp(`^${title.replace(/[()]/g, '\\$&')}$`);
    return page.locator(`${GALLERY} .bk-scn-card[data-bk-source='build']`).filter({ has: page.locator('.bk-scn-title', { hasText: exact }) });
}

for (const device of ['phone', 'desktop']) {
    test(`Campaign Builder by hand on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const { account, page } = await openAccount(app, { phone });
        await openMode(page);
        await openMine(page, phone);

        // 'Build a campaign' sits beside 'Make your own' and 'Import a file', and 'Make from a character' comes last.
        await expect(page.locator(`${GALLERY} .bk-scn-toolbar > .bk-button`)).toHaveText(['Make your own', 'Import a file', 'Build a campaign', 'Make from a character']);
        await press(page, page.locator(`${GALLERY} .bk-scn-build`), phone);
        await expect(page.locator(BUILDER)).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-setup > .bk-page-head`)).toBeHidden();
        await expect(page.locator(`${BUILDER} .bk-bld-title`)).toHaveText('New campaign build');
        await expect(page.locator(`${BUILDER} .bk-bld-tab`)).toHaveText(['Brief', 'Questions', 'Premise', 'World', 'Cast', 'Story', 'Opening', 'Party']);
        await expect(page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='brief']`)).toHaveAttribute('aria-selected', 'true');
        // Nothing is written to the account until the first key.
        expect((await (await page.request.get('/api/boxes-and-kitties/builds')).json()).builds).toEqual([]);

        // Brief: what to play, who runs the table, Bring along and Written by.
        const brief = `Smugglers on a frozen coast, ${device}`;
        await page.locator(`${BUILDER} [data-bk-bld-field='brief']`).fill(brief);
        await saved(page);
        await expect(page.locator(`${BUILDER} .bk-section-title`)).toHaveText(['Who runs the table?', 'Bring along', 'Written by']);
        await expect(page.locator(`${BUILDER} .bk-bld-writer-name`)).toContainText('Current Neconyan connection');
        const gm = page.locator(`${BUILDER} .bk-bld-gm .bk-gm-card`).first();
        await expect(gm).toHaveAttribute('aria-checked', 'false');
        await press(page, gm, phone);
        await expect(gm).toHaveAttribute('aria-checked', 'true');
        const gmId = await gm.getAttribute('data-bk-gm');
        await saved(page);
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator(BUILDER).evaluate(node => node.scrollIntoView({ block: 'start' }));
        await screenshot(page, info, `after-${device}-builder-brief`);

        // Premise, World and Story parts are typed by hand and save themselves.
        await openTab(page, 'premise', phone);
        const premise = await openCard(page, 'premise', phone);
        await premise.locator('[data-bk-bld-field=\'premise.title\']').fill(`The Salt Road ${device}`);
        await premise.locator('[data-bk-bld-field=\'premise.objective\']').fill('Get the last cargo across before the thaw.');
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='premise'] .bk-bld-chip`)).toHaveText('Edited by you');
        await expect(page.locator(`${BUILDER} .bk-bld-title`)).toHaveText(`The Salt Road ${device}`);
        await saved(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-premise`);

        await openTab(page, 'world', phone);
        const places = await openCard(page, 'places', phone);
        await places.locator('[data-bk-bld-field=\'core.places.0\']').fill('The Ice Market');
        await places.locator('[data-bk-bld-field=\'places.0.about\']').fill('Stalls on the frozen bay.');
        await openTab(page, 'cast', phone);
        const people = await openCard(page, 'people', phone);
        await press(page, people.locator('.bk-bld-add'), phone);
        await people.locator('[data-bk-bld-field=\'cast.0.name\']').fill('Mara Vell');
        await saved(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-cast`);
        await openTab(page, 'party', phone);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-party`);

        // Saved to the account: the parts carry the player's words and status.
        const listed = (await (await page.request.get('/api/boxes-and-kitties/builds')).json()).builds;
        expect(listed).toHaveLength(1);
        const id = listed[0].id;
        const stored = (await (await page.request.get(`/api/boxes-and-kitties/builds/${id}`)).json()).build;
        expect(stored.brief.text).toBe(brief);
        expect(stored.setup.gm).toBe(gmId);
        expect(stored.parts.premise).toMatchObject({ status: 'edited', value: { title: `The Salt Road ${device}`, objective: 'Get the last cargo across before the thaw.' } });
        expect(stored.parts.core.value.places[0]).toBe('The Ice Market');
        expect(stored.parts.places.value[0].about).toBe('Stalls on the frozen bay.');
        expect(stored.parts.cast.value[0]).toMatchObject({ name: 'Mara Vell', disposition: 'neutral' });

        // Back returns to Mine, where the build card shows its badge and progress.
        await press(page, page.locator(`${BUILDER} .bk-bld-back`), phone);
        await expect(page.locator(BUILDER)).toHaveCount(0);
        await expect(page.locator(`${ROOT} .bk-setup > .bk-page-head`)).toBeVisible();
        const card = buildCard(page, `The Salt Road ${device}`);
        await expect(card).toBeVisible();
        await expect(card.locator('.bk-badge')).toHaveText(['Campaign build']);
        await expect(card.locator('[data-bk-build-progress]')).toHaveText(/^In progress: \d+ of 12 parts$/);
        await expect(page.locator(`${GALLERY} [data-bk-scn-tab='mine']`)).toHaveText('Mine (1)');
        await actionGrid(card, { play: true });
        expect(await layoutProblems(page)).toEqual([]);
        await card.scrollIntoViewIfNeeded();
        await screenshot(page, info, `after-${device}-mine-build-card`);

        // A reload brings every typed part back.
        await page.reload();
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        // The mode switch is only honoured once the app has started, as the fixture waits on first open.
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
        // The builder was closed, so the reload comes back to the set-up it was opened from, not to the Hall.
        await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeHidden();
        await page.waitForFunction(() => Boolean(document.querySelector('#bk-stylesheet')?.sheet && document.querySelector('#bk-layouts-stylesheet')?.sheet));
        await press(page, page.locator(`${GALLERY} [data-bk-scn-tab='mine']`), phone);
        await press(page, buildCard(page, `The Salt Road ${device}`).locator('[data-bk-build-edit]'), phone);
        await expect(page.locator(BUILDER)).toBeVisible();
        await expect(page.locator(`${BUILDER} [data-bk-bld-field='brief']`)).toHaveValue(brief);
        await expect(page.locator(`${BUILDER} .bk-bld-gm .bk-gm-card[data-bk-gm='${gmId}']`)).toHaveAttribute('aria-checked', 'true');
        await openTab(page, 'world', phone);
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='places'] .bk-bld-summary`)).toHaveText('The Ice Market');
        const reopened = await openCard(page, 'places', phone);
        await expect(reopened.locator('[data-bk-bld-field=\'places.0.about\']')).toHaveValue('Stalls on the frozen bay.');

        // Typing that never reached the account is offered back on the next visit.
        await page.route('**/api/boxes-and-kitties/builds/*', route => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
        await reopened.locator('[data-bk-bld-field=\'places.0.about\']').fill('Stalls on the frozen bay, lit by whale oil.');
        await expect(page.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved on this device only', { timeout: 15000 });
        await expect(page.locator(`${BUILDER} .bk-bld-alert`)).toHaveText('This build could not be saved to your account. Try again in a moment.');
        expect(await page.evaluate(key => Boolean(localStorage.getItem(key)), `neconyan:boxes-and-kitties:build-copy:v1:${id}`)).toBe(true);
        const second = await account.open({ workspace: false, timeout: 30000 });
        await second.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openMode(second);
        await openMine(second, phone);
        await press(second, buildCard(second, `The Salt Road ${device}`).locator('[data-bk-build-edit]'), phone);
        const restore = second.locator(`${BUILDER} .bk-bld-restore`);
        await expect(restore).toHaveText('Restore what you typed on this device');
        // The long label stays on one line: the pair stacks at full width on a phone.
        expect((await restore.boundingBox()).height).toBeLessThan(52);
        expect(await layoutProblems(second)).toEqual([]);
        await screenshot(second, info, `after-${device}-builder-restore`);
        // The restore button is the one primary action here: check it under a pale and a dark accent.
        for (const [name, theme, accent] of [['mint-glass', 'Neconyan Calico', MINT], ['plum-wine', 'Neconyan Calico Dark', PLUM]]) {
            await useTheme(second, theme);
            await useAccent(second, accent);
            await settle(second);
            expect(await contrastProblems(second, { text: ['.bk-bld-restore span', '.bk-bld-tab', '.bk-bld-title', '.bk-bld-save', '.bk-bld-kicker'] })).toEqual([]);
            await screenshot(second, info, `after-${device}-builder-restore-${name}`);
        }
        // Windows 98 fills a pressed quiet button with some of the accent; its label stays readable.
        await useStyle(second, 'windows-98');
        await useAccent(second, MINT);
        await second.locator(`${BUILDER} .bk-bld-version`).hover();
        await settleCssTransitions(second);
        expect(await contrastProblems(second, { text: ['.bk-bld-version'] }), 'windows-98').toEqual([]);
        await useStyle(second, 'calico');
        await useTheme(second, 'Neconyan Calico');
        await press(second, restore, phone);
        await expect(second.locator(`${BUILDER} .bk-bld-recover`)).toBeHidden();
        await expect(second.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved', { timeout: 15000 });
        await page.close();
        const restored = (await (await second.request.get(`/api/boxes-and-kitties/builds/${id}`)).json()).build;
        expect(restored.parts.places.value[0].about).toBe('Stalls on the frozen bay, lit by whale oil.');

        // Simple Mode drops 'Save a version'; the primary button stands alone at the bar's full width.
        await expect(second.locator(`${BUILDER} .bk-bld-version`)).toBeVisible();
        await second.evaluate(() => {
            document.documentElement.classList.add('neconyan-simple-mode');
            window.dispatchEvent(new CustomEvent('neconyan:simple-mode-changed', { detail: { enabled: true } }));
        });
        await expect(second.locator(`${BUILDER} .bk-bld-version`)).toBeHidden();
        expect(await primaryAlone(second, phone)).toBe(true);
        await second.evaluate(() => {
            document.documentElement.classList.remove('neconyan-simple-mode');
            window.dispatchEvent(new CustomEvent('neconyan:simple-mode-changed', { detail: { enabled: false } }));
        });

        // 'Save a version' keeps a snapshot.
        await press(second, second.locator(`${BUILDER} .bk-bld-version`), phone);
        await expect(second.locator(`${BUILDER} .bk-bld-bar-note`).first()).toHaveText(/^Saved a version: .+\.$/);
        expect((await (await second.request.get(`/api/boxes-and-kitties/builds/${id}/versions`)).json()).versions).toHaveLength(1);

        // Duplicate, Export, Import and Delete from the card.
        await press(second, second.locator(`${BUILDER} .bk-bld-back`), phone);
        const original = buildCard(second, `The Salt Road ${device}`);
        await press(second, original.locator('[data-bk-build-copy]'), phone);
        await expect(second.locator(`${GALLERY} .bk-scn-status`)).toHaveText(`The Salt Road ${device} (copy) is in Mine.`);
        const exportHref = await original.locator('[data-bk-build-export]').getAttribute('href');
        const file = await (await second.request.get(exportHref)).json();
        expect(file.schema).toBe('bk.build-file/2');
        expect(JSON.stringify(file)).not.toMatch(/Current Neconyan connection|profileId/);
        file.title = `Imported Road ${device}`;
        await second.locator(`${GALLERY} input.bk-scn-file`).setInputFiles({ name: 'salt.bk-build.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
        await expect(second.locator(`${GALLERY} .bk-scn-status`)).toContainText('was imported.');
        await expect(second.locator(`${GALLERY} .bk-scn-card[data-bk-source='build']`)).toHaveCount(3);
        const copy = buildCard(second, `The Salt Road ${device} (copy)`);
        await press(second, copy.locator('[data-bk-build-delete]'), phone);
        await expect(copy.locator('[data-bk-build-delete]')).toHaveText('Delete for good');
        await press(second, copy.locator('[data-bk-build-delete]'), phone);
        await expect(second.locator(`${GALLERY} .bk-scn-status`)).toHaveText(`The Salt Road ${device} (copy) was deleted.`);
        await expect(second.locator(`${GALLERY} .bk-scn-card[data-bk-source='build']`)).toHaveCount(2);

        // 'Build out' opens a build seeded from one of the player's scenarios; the scenario stays as it was.
        await press(second, second.locator(`${GALLERY} .bk-scn-make`), phone);
        const editor = second.locator(`${ROOT} .bk-scn-editor`);
        await editor.locator('[data-bk-scn-field=\'title\']').fill(`Lantern Watch ${device}`);
        await editor.locator('[data-bk-scn-field=\'objective\']').fill('Keep the lamp lit until dawn.');
        await press(second, editor.locator('.bk-scn-save'), phone);
        const scenarioCard = second.locator(`${GALLERY} .bk-scn-card[data-bk-source='user']`).filter({ hasText: `Lantern Watch ${device}` });
        await expect(scenarioCard.locator('.bk-scn-action')).toHaveText(['Edit', 'Build out', 'Export', 'Delete']);
        await actionGrid(scenarioCard);
        expect(await layoutProblems(second)).toEqual([]);
        await scenarioCard.scrollIntoViewIfNeeded();
        await screenshot(second, info, `after-${device}-mine-scenario-card`);
        await press(second, scenarioCard.locator('[data-bk-scn-build]'), phone);
        await expect(second.locator(`${BUILDER} .bk-bld-title`)).toHaveText(`Lantern Watch ${device}`);
        await openTab(second, 'premise', phone);
        await expect(second.locator(`${BUILDER} [data-bk-bld-card='premise'] .bk-bld-chip`)).toHaveText('Drafted');
        await press(second, second.locator(`${BUILDER} .bk-bld-back`), phone);
        await expect(second.locator(`${GALLERY} [data-bk-scn-tab='mine']`)).toHaveText('Mine (4)');
    });
}
