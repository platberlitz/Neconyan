import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot, settle, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, openTab } from './boxes-and-kitties-builder-e2e-fixture.js';

// Reusing a start as a campaign build (milestone M10). 'Build out' on a copy of a bundled
// adventure asks first, then opens the whole world sealed ('Keep the secrets sealed') or open
// ('Show me the secrets of this adventure'). A running campaign's table menu keeps its beginning
// as a sealed build; an ended campaign's Chronicle keeps it as an open build that plays. 'Play
// again' stays as it is.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;

function storedBuild(app, id) {
    return JSON.parse(fs.readFileSync(path.join(app.dataRoot, 'default-user', 'boxes-and-kitties', 'builds', id, 'build.json'), 'utf8'));
}

function buildsOf(page) {
    return page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/builds', { credentials: 'same-origin' })).json()).builds);
}

async function openTableMenu(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible({ timeout: 5000 });
}

for (const device of ['phone', 'desktop']) {
    test(`build out a bundled copy and keep campaigns as builds on ${device}`, async ({ app }, info) => {
        test.setTimeout(360000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        const errors = [];
        page.on('pageerror', error => errors.push(String(error?.message || error)));
        await openMode(page);

        // 'Build out' on a copy of a bundled adventure asks before it shows any secret.
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${GALLERY} [data-bk-scn-copy='crown-of-thistles']`), phone);
        await expect(page.locator(`${ROOT} .bk-scn-editor`)).toBeVisible();
        await press(page, page.locator(`${ROOT} .bk-scn-editor .bk-scn-cancel`), phone);
        await press(page, page.locator(`${GALLERY} [data-bk-scn-tab='mine']`), phone);
        const copy = page.locator(`${GALLERY} .bk-scn-card[data-bk-source='user']`).first();
        const out = copy.locator('[data-bk-scn-build]');
        await expect(out).toHaveAttribute('aria-expanded', 'false');
        await press(page, out, phone);
        await expect(out).toHaveAttribute('aria-expanded', 'true');
        await expect(copy.locator('[data-bk-scn-reveal]')).toHaveText('Show me the secrets of this adventure');
        await expect(copy.locator('[data-bk-scn-seal]')).toHaveText('Keep the secrets sealed');
        await copy.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-build-out-ask`);
        await press(page, copy.locator('[data-bk-scn-seal]'), phone);
        await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-sealed', 'true');
        await openTab(page, 'story', phone);
        await expect(page.locator(`${BUILDER} .bk-bld-panel`)).toContainText('Sealed until the campaign ends.');
        const sealedId = await page.locator(BUILDER).getAttribute('data-bk-build-id');
        const sealedBuild = storedBuild(app, sealedId);
        expect(sealedBuild.origin.layout.seed).toBe('bundled|crown-of-thistles');
        expect(await page.locator(BUILDER).innerText()).not.toContain(sealedBuild.parts.core.value.digest);
        await press(page, page.locator(`${BUILDER} .bk-bld-back`), phone);

        // Asked to show its secrets, the same 'Build out' opens the whole world to read and change.
        await press(page, out, phone);
        await press(page, copy.locator('[data-bk-scn-reveal]'), phone);
        await expect(page.locator(BUILDER)).toHaveAttribute('data-bk-sealed', 'false');
        await openTab(page, 'world', phone);
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='truth'] .bk-bld-chip`)).toHaveText('Drafted');
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='truth'] .bk-bld-summary`)).toContainText(sealedBuild.parts.core.value.digest.slice(0, 40));
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-build-out-open`);
        await press(page, page.locator(`${BUILDER} .bk-bld-back`), phone);

        // A running campaign: the table menu keeps its beginning, sealed.
        const id = await page.evaluate(async () => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const begun = await createApi().call('POST', '/begin', { scenarioId: 'crown-of-thistles', character: { name: 'Wren Ashdown', archetype: 'scout' }, accept: true, tier: 'alley-cat', length: 'short' });
            return begun.campaignId;
        });
        await page.goto(`/boxes-and-kitties?campaign=${id}`);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await waitForChoices(page);
        await openTableMenu(page, phone);
        const keepItem = page.locator(`${ROOT} .bk-menu .bk-menu-keep-build`);
        await expect(keepItem).toHaveText('Keep as a build');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-keep-menu`);
        const before = (await buildsOf(page)).length;
        await press(page, keepItem, phone);
        await expect.poll(async () => (await buildsOf(page)).length).toBe(before + 1);
        const kept = (await buildsOf(page)).find(card => card.origin === 'campaign');
        expect(kept.sealed).toBe(true);
        expect(kept.progress.label).toBe('Ready to play');

        // The same campaign, ended: its Chronicle keeps it open, and 'Play again' is still there.
        await page.evaluate(async campaignId => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const view = await api.call('GET', `/campaigns/${campaignId}`);
            await api.call('POST', `/campaigns/${campaignId}/forfeit`, { seq: view.state.seq, confirm: 'forfeit' });
        }, id);
        await expect.poll(() => page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/archive', { credentials: 'same-origin' })).json()).items?.length ?? 0), { timeout: 30000 }).toBe(1);
        await page.goto(`/boxes-and-kitties?chronicle=${id}`);
        await expect(page.locator(`${ROOT} .bk-chronicle`)).toBeVisible({ timeout: 15000 });
        await expect(page.locator(`${ROOT} .bk-chronicle-actions .bk-chronicle-restart`)).toHaveText('Play again');
        const keep = page.locator(`${ROOT} .bk-chronicle-actions .bk-chronicle-keep`);
        await expect(keep).toHaveText('Keep as a build');
        await press(page, keep, phone);
        await expect(page.locator(`${ROOT} .bk-chronicle [role='status']`).first()).toHaveText('Kept as a build. Find it in Mine.');
        await expect(keep).toHaveText('Kept');
        await expect(keep).toBeDisabled();
        const open = (await buildsOf(page)).filter(card => card.origin === 'campaign' && !card.sealed);
        expect(open).toHaveLength(1);
        expect(open[0].progress.label).toBe('Ready to play');
        await page.mouse.move(0, 0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-keep-chronicle`);
        expect(errors).toEqual([]);
    });
}
