/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { follow, openKamige, phase, playOne, settled, showEvidence } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Testimony and deductions (milestone V4): the bundled mystery's hearing, reached and won by a reader with no model connected.

test.describe.configure({ mode: 'serial' });

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`Mrs Thistlewood's account breaks on ${size} with no model`, async ({ app }, info) => {
        test.setTimeout(420000);
        const { page } = await openAccount(app, { phone, contextOptions: { reducedMotion: 'no-preference' } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const shot = async name => {
            // A still picture waits for the panel's flourish to end.
            await expect.poll(() => page.evaluate(() => document.querySelector('.bk-hearing')?.getAnimations({ subtree: true }).length ?? 0)).toBe(0);
            await screenshot(page, info, `kamige-hearing-${name}-${size}`);
        };
        const at = selector => page.locator(`${ROOT} .bk-page--choices ${selector}`);

        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'Twelve for Supper' }).first(), phone);
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);

        // Chapter one, with its question at the end.
        let asked = false;
        for (let turn = 0; turn < 60 && await phase(page) !== 'awaiting-advance'; turn += 1) {
            await goToChoicesPage(page, phone);
            if (!asked && await at('.bk-hearing').count()) {
                asked = true;
                await expect(at('.bk-hearing')).toContainText('Who is the twelfth chair for?');
                await expect(at('.bk-hearing-pips')).toHaveAttribute('aria-label', 'Tries: 3 of 3');
                expect(await layoutProblems(page)).toEqual([]);
                await shot('question');
            }
            await follow(page, () => playOne(page, phone, turn));
            await settled(page);
        }
        expect(asked, 'chapter one asks its question').toBe(true);
        expect(await phase(page)).toBe('awaiting-advance');

        const next = page.locator(`${ROOT} .bk-pager-next`);
        for (let turned = 0; turned < 40 && await next.isEnabled(); turned += 1) await press(page, next, phone);
        await press(page, page.locator(`${ROOT} .bk-offer`).first(), phone);
        await press(page, page.getByRole('button', { name: 'Begin the next chapter' }), phone);
        await expect.poll(() => phase(page), { timeout: 30000 }).toBe('awaiting-choice');
        await expect(page.locator(`${ROOT} .bk-topbar-meta`).first()).toContainText('Chapter 2');
        await shot('chapter-two');

        // Chapter two, up to the hearing.
        const hear = at('.bk-plaque-plain[data-bk-kind="hearing"]:not([disabled])');
        for (let turn = 0; turn < 60; turn += 1) {
            await goToChoicesPage(page, phone);
            if (await hear.count()) break;
            await follow(page, () => playOne(page, phone, turn));
            await settled(page);
        }
        await expect(hear).toHaveText('Hear what Mrs Thistlewood has to say');
        await expect(at('.bk-hearing-notice'), 'the last question has nothing to say here').toHaveCount(0);
        await shot('card');
        await follow(page, () => press(page, hear, phone));

        const pips = at('.bk-hearing-pips');
        const number = value => at('.bk-hearing-number').nth(value - 1);
        await expect(at('.bk-hearing-number')).toHaveCount(5);
        await expect(pips).toHaveAttribute('aria-label', 'Patience: 5 of 5');
        await shot('open');
        expect(await layoutProblems(page)).toEqual([]);

        // Press costs nothing.
        await press(page, number(4), phone);
        await expect(at('.bk-hearing-text')).toContainText('fork on the left');
        await follow(page, () => press(page, at('.bk-hearing-press'), phone));
        await expect(at('.bk-hearing-more')).toBeVisible();
        await expect(pips).toHaveAttribute('aria-label', 'Patience: 5 of 5');
        await shot('pressed');

        // A wrong thing shown costs one pip.
        await press(page, number(1), phone);
        await press(page, at('.bk-hearing-present'), phone);
        await expect(page.locator(`${ROOT} .bk-present-option`).first()).toBeVisible();
        await shot('picker');
        expect(await layoutProblems(page)).toEqual([]);
        await press(page, page.locator(`${ROOT} .bk-present-back`), phone);
        await follow(page, () => showEvidence(page, phone, ['item:van-slip']));
        await expect(pips).toHaveAttribute('aria-label', 'Patience: 4 of 5');
        await expect(at('.bk-hearing-notice')).toBeVisible();
        for (const part of ['.bk-hearing-pips', '.bk-hearing-notice', '.bk-hearing-text']) {
            await expect(at(part), `${part} is in view after the picker closes`).toBeInViewport({ ratio: 1 });
        }
        await shot('wrong');

        // The two contradictions break her account.
        await press(page, number(4), phone);
        await follow(page, () => showEvidence(page, phone, ['fact:twelfth-place-left-handed']));
        await expect(at('.bk-hearing-broken')).toBeVisible();
        await expect(number(4)).toHaveAttribute('data-bk-broken', 'true');
        await shot('broken');
        expect(await layoutProblems(page)).toEqual([]);
        await press(page, number(5), phone);
        await follow(page, () => showEvidence(page, phone, ['item:van-slip']));
        await expect(at('.bk-hearing')).toContainText('She squeezed my hand.');
        await expect(at('.bk-hearing-present')).toHaveCount(0);
        await shot('won');
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
    });
}
