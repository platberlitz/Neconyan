/* global document */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, openTab } from './boxes-and-kitties-builder-e2e-fixture.js';

// Building from Surprise Me (milestone M9). 'Build it with me' asks first whether the build shows
// its secrets, then opens a build that carries the brief, the ticked genres, the docked lorebook
// and the chosen main character; a failure keeps the brief, shows the real reason and offers
// Retry. 'Keep this surprise' keeps the drawn surprise as a sealed build, listed under 'Kept
// surprises' and in Mine with a 'Sealed' badge, and a sealed build shows none of its secrets.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;
const PANEL = `${GALLERY} .bk-srp`;
const BRIEF = 'A thorny court intrigue in a hedge kingdom, with a missing crown.';
const BOOK = 'Hedge Court Notes';
const LEAD = 'Mira Quill';
const REFUSED = 'You have 40 campaign builds, the most the game keeps. Delete one you no longer need, then try again.';

function buildsDir(app) {
    return path.join(app.dataRoot, 'default-user', 'boxes-and-kitties', 'builds');
}

function storedBuild(app, id) {
    return JSON.parse(fs.readFileSync(path.join(buildsDir(app), id, 'build.json'), 'utf8'));
}

for (const device of ['phone', 'desktop']) {
    test(`build from Surprise Me and keep surprises on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const worlds = path.join(app.dataRoot, 'default-user', 'worlds');
        fs.mkdirSync(worlds, { recursive: true });
        fs.writeFileSync(path.join(worlds, `${BOOK}.json`), JSON.stringify({
            entries: { 0: { uid: 0, key: ['crown'], comment: 'The court', content: 'The hedge court keeps a book of favours.', constant: false, disable: false, order: 100 } },
        }));
        const { account, page } = await openAccount(app, { phone });
        const created = await account.context.request.post('/api/characters/create', {
            headers: account.headers,
            data: { ch_name: LEAD, description: `${LEAD} keeps the hedge gate and never lies.` },
        });
        expect(created.ok(), await created.text()).toBe(true);
        const errors = [];
        page.on('pageerror', error => errors.push(String(error?.message || error)));
        const answers = [];
        page.on('response', async response => {
            if (!/\/api\/boxes-and-kitties\/builds/.test(new URL(response.url()).pathname)) return;
            try {
                answers.push(await response.text());
            } catch {
                // An aborted request has no body to check.
            }
        });

        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='surprise']`), phone);
        await expect(page.locator(PANEL)).toBeVisible();

        // The brief, a ticked genre, the lorebook and one main character.
        await page.locator(`${PANEL} [data-bk-surprise-instructions]`).fill(BRIEF);
        await press(page, page.locator(`${PANEL} .bk-srp-tick`).filter({ has: page.locator('[data-bk-srp-genre=\'high-fantasy\']') }), phone);
        const extras = page.locator(`${PANEL} .bk-srp-extras`);
        const lore = extras.locator('details[data-bk-setup-extra=\'lore\']');
        await press(page, lore.locator('summary'), phone);
        await press(page, lore.locator(`input[data-bk-lore-book="${BOOK}"]`), phone);
        const cast = extras.locator('details[data-bk-setup-extra=\'cast\']');
        await press(page, cast.locator('summary'), phone);
        const row = cast.locator('.bk-cast-picker-row').filter({ hasText: LEAD });
        await expect(row).toBeVisible({ timeout: 15000 });
        await press(page, row.locator('.bk-cast-picker-option'), phone);
        await press(page, row.locator('.bk-cast-role-toggle'), phone);
        await expect(row.locator('.bk-cast-role-toggle')).toHaveText('Main character');

        // 'Build it with me' asks first; a refused build keeps the brief and offers Retry.
        const buildWith = page.locator(`${PANEL} .bk-srp-build`);
        await expect(buildWith).toHaveText('Build it with me');
        await press(page, buildWith, phone);
        await expect(buildWith).toHaveAttribute('aria-expanded', 'true');
        const see = page.locator(`${PANEL} .bk-srp-see`);
        const seal = page.locator(`${PANEL} .bk-srp-seal`);
        await expect(see).toHaveText('See everything');
        await expect(seal).toHaveText('Keep the secrets sealed');
        await page.mouse.move(0, 0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => document.querySelector('#bk-root .bk-srp-build-row')?.scrollIntoView({ block: 'center' }));
        await screenshot(page, info, `after-${device}-builder-surprise-ask`);
        await page.route('**/api/boxes-and-kitties/builds', route => (route.request().method() === 'POST'
            ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'build_limit', message: REFUSED }) })
            : route.fallback()));
        await press(page, seal, phone);
        const alert = page.locator(`${PANEL} .bk-srp-build-row [role='alert']`);
        await expect(alert).toHaveText(`${REFUSED} Your brief is kept.`);
        await expect(page.locator(`${PANEL} [data-bk-surprise-instructions]`)).toHaveValue(BRIEF);
        await page.mouse.move(0, 0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => document.querySelector('#bk-root .bk-srp-build-row')?.scrollIntoView({ block: 'center' }));
        await screenshot(page, info, `after-${device}-builder-surprise-error`);
        await page.unroute('**/api/boxes-and-kitties/builds');
        await press(page, page.locator(`${PANEL} .bk-srp-build-retry`), phone);

        // The builder opens sealed, carrying the brief, the genre, the lorebook and the main character.
        await expect(page.locator(BUILDER)).toBeVisible();
        await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-sealed', 'true');
        await expect(page.locator(`${BUILDER} .bk-bld-head .bk-badge`)).toHaveText('Sealed');
        await expect(page.locator(`${BUILDER} .bk-bld-panel textarea`).first()).toHaveValue(BRIEF);
        const id = await page.locator(BUILDER).getAttribute('data-bk-build-id');
        let build = storedBuild(app, id);
        expect(build.sealed).toBe(true);
        expect(build.origin.kind).toBe('surprise');
        expect(build.brief).toEqual({ text: BRIEF, genres: ['high-fantasy'], mode: 'auto' });
        expect(build.setup.lore.books).toEqual([BOOK]);
        expect(build.setup.castSelection?.id).toBeTruthy();
        const selection = await (await page.request.get(`/api/boxes-and-kitties/cast-selections/${build.setup.castSelection.id}`)).json();
        expect((selection.selection ?? selection).items.map(item => [item.name, item.role])).toEqual([[LEAD, 'starter']]);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-sealed`);

        // Back to the gallery, then draw a surprise and keep it.
        await press(page, page.locator(`${BUILDER} .bk-bld-back`), phone);
        await expect(page.locator(BUILDER)).toHaveCount(0);
        await press(page, page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='surprise']`), phone);
        await page.locator(`${PANEL} [data-bk-surprise-instructions]`).fill('');
        await press(page, page.locator(`${PANEL} .bk-srp-draw`), phone);
        const card = page.locator(`${PANEL} .bk-srp-card`);
        await expect(card).toBeVisible({ timeout: 60000 });
        const title = (await card.locator('.bk-scn-title').textContent()).trim();
        const keep = card.locator('.bk-srp-keep');
        await expect(keep).toHaveText('Keep this surprise');
        await press(page, keep, phone);
        await expect(keep).toHaveText('Kept');
        await expect(keep).toBeDisabled();
        await expect(page.locator(`${GALLERY} .bk-scn-status`)).toHaveText('Kept. Find it under Kept surprises and in Mine.');
        const keptList = page.locator(`${PANEL} .bk-srp-kept`);
        await expect(keptList).toBeVisible();
        const keptCard = keptList.locator('.bk-scn-card').filter({ hasText: title });
        await expect(keptCard.locator('.bk-badge')).toHaveText(['Campaign build', 'Sealed']);
        // Every sealed build started from Surprise Me is listed there: the kept draw and the sealed 'Build it with me'.
        await expect(keptList.locator('.bk-scn-card')).toHaveCount(2);
        await page.mouse.move(0, 0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => document.querySelector('#bk-root .bk-srp-kept')?.scrollIntoView({ block: 'start' }));
        await screenshot(page, info, `after-${device}-builder-kept-surprises`);

        // Mine lists it too, sealed; opened, it shows no secret.
        await press(page, page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='mine']`), phone);
        const mineCard = page.locator(`${GALLERY} .bk-scn-list .bk-scn-card[data-bk-source='build']`).filter({ hasText: title });
        await expect(mineCard.locator('.bk-badge')).toHaveText(['Campaign build', 'Sealed']);
        await expect(mineCard.locator('[data-bk-build-progress]')).toHaveText('Ready to play');
        await press(page, mineCard.locator('[data-bk-build-edit]'), phone);
        await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-sealed', 'true');
        const keptId = await page.locator(BUILDER).getAttribute('data-bk-build-id');
        build = storedBuild(app, keptId);
        const secrets = [
            build.parts.core.value.digest,
            ...build.parts.cast.value.map(person => person.secret),
            ...build.parts.facts.value,
            ...build.parts.places.value.flatMap(place => place.actions),
        ].filter(text => typeof text === 'string' && text.length > 12);
        expect(secrets.length).toBeGreaterThan(10);
        await openTab(page, 'world', phone);
        await expect(page.locator(`${BUILDER} .bk-bld-panel`)).toContainText('Sealed until the campaign ends.');
        await openTab(page, 'cast', phone);
        const shown = await page.locator(BUILDER).innerText();
        for (const secret of secrets) expect(shown.includes(secret), secret).toBe(false);
        for (const answer of answers) for (const secret of secrets) expect(answer.includes(secret), secret).toBe(false);
        await openTab(page, 'world', phone);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-sealed-world`);
        expect(errors).toEqual([]);
    });
}
