/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, chooseBest, layoutProblems, openAccount, openMode, playToEnd, press, screenshot, tableState, takeAdvance, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// Party members in battle (section 14.11): Bella fights beside you, takes a
// stance between rounds, can follow up with a combo, and whoever falls stays
// fallen. Combos and deaths depend on the dice, so the deterministic cases
// live in the Jest suites; this one checks the browser path end to end.

test.describe.configure({ mode: 'serial' });

const STANCE = 'protective';

function battleRound(page) {
    return page.evaluate(() => {
        const panel = document.querySelector('#bk-root .bk-battle');
        return panel ? panel.dataset.bkRound : '';
    });
}

function partyList(page) {
    return page.evaluate(() => [...document.querySelectorAll('#bk-root .bk-party-member')].map(item => ({
        id: item.dataset.memberId,
        text: item.textContent,
    })));
}

// Plays ordinary turns until the table offers a fight.
async function findEncounter(page, phone) {
    const encounter = page.locator(`${ROOT} .bk-encounter .bk-plaque`);
    for (let step = 0; step < 40; step++) {
        const state = await waitForChoices(page);
        if (state.view !== 'table') break;
        if (await encounter.count()) return true;
        if (state.offers) {
            await takeAdvance(page, phone);
            continue;
        }
        if (state.resume) {
            await press(page, page.locator(`${ROOT} .bk-resume`), phone);
            continue;
        }
        const before = await page.locator(`${ROOT} .bk-story .bk-entry`).count();
        await chooseBest(page, phone);
        await expect.poll(async () => {
            const now = await tableState(page);
            return now.view !== 'table' || await page.locator(`${ROOT} .bk-story .bk-entry`).count() > before;
        }, { timeout: 30000 }).toBe(true);
    }
    return false;
}

for (const device of ['desktop', 'phone']) {
    test(`Bella fights beside you with a stance on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        await openMode(page);

        await beginCampaign(page, {
            phone,
            name: 'Pip Marlow',
            tier: 'housecat',
            length: 'standard',
            gm: 'bella',
            beforeBegin: async () => {
                await press(page, page.locator(`${ROOT} .bk-gm-story label`), phone);
                await expect(page.locator('#bk-setup-gm-story')).toBeChecked();
            },
        });

        // Bella joins as a member of the party, shown beside the sheet.
        await expect.poll(async () => (await partyList(page)).map(member => member.id)).toContain('bella');

        expect(await findEncounter(page, phone), 'the table offers a fight').toBe(true);
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), phone);
        await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);
        await screenshot(page, info, `battle-${device}-start`);

        // A stance is picked between rounds and travels with the next move.
        const stance = page.locator(`${ROOT} .bk-stance[data-member-id='bella'][data-stance='${STANCE}']`);
        await expect(stance).toBeVisible();
        await press(page, stance, phone);
        await expect(stance).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator(`${ROOT} .bk-stance[data-member-id='bella'][data-stance='balanced']`)).toHaveAttribute('aria-pressed', 'false');
        expect(await layoutProblems(page)).toEqual([]);

        const firstRound = await battleRound(page);
        const sent = page.waitForRequest(request => request.method() === 'POST' && /\/choose$/.test(new URL(request.url()).pathname));
        await chooseBest(page, phone);
        const body = JSON.parse((await sent).postData() || '{}');
        expect(body.stances).toEqual({ bella: STANCE });

        let combos = 0;
        let rounds = 0;
        let round = firstRound;
        for (let step = 0; step < 14; step++) {
            await expect.poll(async () => {
                const state = await tableState(page);
                const now = await battleRound(page);
                if (state.view !== 'table' || !now) return 'over';
                return now !== round && state.phase === 'awaiting-choice' && state.plaques ? 'next' : 'waiting';
            }, { timeout: 30000, message: 'the round resolves' }).not.toBe('waiting');
            rounds++;
            round = await battleRound(page);
            if (!round) break;
            if (rounds === 1) {
                // The server now holds the stance, so it stays picked.
                const held = page.locator(`${ROOT} .bk-stance[data-member-id='bella'][data-stance='${STANCE}']`);
                if (await held.count()) await expect(held).toHaveAttribute('aria-pressed', 'true');
            }
            const more = page.locator(`${ROOT} .bk-battle-more`);
            if (await more.isVisible()) await press(page, more, phone);
            const combo = page.locator(`${ROOT} .bk-plaques .bk-plaque[data-bk-card='combo']:not([disabled])`);
            if (await combo.count()) {
                combos++;
                await press(page, combo.first(), phone);
                continue;
            }
            await chooseBest(page, phone);
        }
        info.annotations.push({ type: 'battle', description: `${rounds} rounds, ${combos} combos taken` });
        await screenshot(page, info, `battle-${device}-after`);

        // Afterwards Bella is either still in the party or among the fallen, never both.
        const fallen = await page.evaluate(() => /Bella/.test(document.querySelector('#bk-root .bk-avatar')?.textContent || '')
            && document.querySelector('#bk-root .bk-avatar')?.dataset.bkAlive === 'false');
        const members = (await partyList(page)).map(member => member.id);
        if (fallen) expect(members).not.toContain('bella');
        else expect(members).toContain('bella');
        expect(await layoutProblems(page)).toEqual([]);
    });
}

test('the camp keeps Bella back and the Chronicle remembers the party', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await beginCampaign(page, {
        name: 'Pip Marlow',
        tier: 'housecat',
        length: 'short',
        gm: 'bella',
        beforeBegin: async () => {
            await press(page, page.locator(`${ROOT} .bk-gm-story label`), false);
            await expect(page.locator('#bk-setup-gm-story')).toBeChecked();
        },
    });
    await expect.poll(async () => (await partyList(page)).map(member => member.id)).toContain('bella');

    let camped = false;
    await playToEnd(page, {
        onActBreak: async () => {
            if (camped) return;
            const toggle = page.locator(`${ROOT} .bk-act-break .bk-party-toggle[aria-pressed='true']`).first();
            if (!await toggle.count()) return;
            await press(page, toggle, false);
            await expect(page.locator(`${ROOT} .bk-act-break .bk-party-note`)).toContainText('fighting');
            const keep = page.locator(`${ROOT} .bk-act-break .bk-party-keep`);
            await expect(keep).toBeEnabled();
            const sent = page.waitForResponse(response => response.request().method() === 'POST' && /\/party$/.test(new URL(response.url()).pathname));
            await press(page, keep, false);
            expect((await sent).status()).toBe(200);
            await expect(page.locator(`${ROOT} .bk-party-camp .bk-party-member[data-member-id='bella']`)).toBeVisible();
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, 'party-camp-desktop');
            camped = true;
        },
    });
    expect(camped, 'an act break offered the camp').toBe(true);

    const ending = page.locator(`${ROOT} .bk-ending`);
    await expect(ending).toBeVisible({ timeout: 30000 });
    await press(page, ending.locator('.bk-open-chronicle'), false);
    const chronicle = page.locator(`${ROOT} .bk-chronicle`);
    await expect(chronicle).toBeVisible({ timeout: 30000 });
    await expect(chronicle.locator('.bk-chronicle-powers h2')).toHaveText('Powers');
    await expect(chronicle.locator('.bk-chronicle-powers li').first()).toBeVisible();
    const fallen = chronicle.locator('.bk-chronicle-fallen');
    await expect(fallen.locator('h2')).toHaveText('The Fallen');
    await expect(fallen).toContainText(/Nobody fell\.|Bella/);
    expect(await layoutProblems(page)).toEqual([]);
    await chronicle.locator('.bk-chronicle-powers').scrollIntoViewIfNeeded();
    await screenshot(page, info, 'chronicle-party-desktop');
});
