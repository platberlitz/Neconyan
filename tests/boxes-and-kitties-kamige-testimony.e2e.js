/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { ROOT, goToChoice, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, press, screenshot, useAccent, useTheme } from './boxes-and-kitties-e2e-helpers.js';
import { closeStageCard, follow, openKamige, phase, playOne, scrollCue, settled, showEvidence, wholeInPage } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Testimony and deductions (milestone V4): the bundled mystery's hearing, reached and won by a reader with no model connected.

test.describe.configure({ mode: 'serial' });

/** How far down the narrator the hearing's panel starts, as a share of his whole figure. */
const panelStart = page => page.evaluate(() => {
    const figure = document.querySelector('#bk-root .bk-actor-slot img').getBoundingClientRect();
    const panel = document.querySelector('#bk-root .bk-page--choices[data-bk-active="true"]').getBoundingClientRect();
    return (panel.top - figure.top) / figure.height;
});

/** The contrast of a plain card's border with its own fill, as painted. */
const borderContrast = page => page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const paint = (...colours) => {
        ctx.clearRect(0, 0, 1, 1);
        for (const colour of colours) {
            ctx.fillStyle = colour;
            ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map(value => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(document.querySelector('.bk-page--choices[data-bk-active="true"] .bk-plaque-plain'));
    const [dark, light] = [paint('black', style.backgroundColor), paint('black', style.backgroundColor, style.borderTopColor)].sort((a, b) => a - b);
    return (light + 0.05) / (dark + 0.05);
});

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
            await expect.poll(() => scrollCue(page), { message: name }).toBe('');
            await screenshot(page, info, `kamige-hearing-${name}-${size}`);
        };
        const at = selector => page.locator(`${ROOT} .bk-page--choices ${selector}`);
        const choose = async locator => {
            await goToChoice(page, locator, phone);
            await press(page, locator, phone);
        };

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
            await closeStageCard(page, phone);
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

        await closeStageCard(page, phone);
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
            await closeStageCard(page, phone);
            await goToChoicesPage(page, phone);
            if (await hear.count()) break;
            await follow(page, () => playOne(page, phone, turn));
            await settled(page);
        }
        await expect(hear).toHaveText('Hear what Mrs Thistlewood has to say');
        await expect(at('.bk-hearing-notice'), 'the last question has nothing to say here').toHaveCount(0);
        await shot('card');
        await follow(page, () => choose(hear));

        const pips = at('.bk-hearing-pips');
        const number = value => at('.bk-hearing-number').nth(value - 1);
        await expect(at('.bk-hearing-number')).toHaveCount(5);
        await expect(pips).toHaveAttribute('aria-label', 'Patience: 5 of 5');
        await shot('open');
        await expect(page.locator(`${ROOT} .bk-bond-chip:visible, ${ROOT} .bk-bond-why:visible`), 'nothing lies over the hearing or pushes it up').toHaveCount(0);
        // On a desktop the panel starts below the narrator's chin, about 0.15 of the way down him.
        if (!phone) expect(await panelStart(page)).toBeGreaterThan(0.17);
        expect(await layoutProblems(page)).toEqual([]);

        // Press costs nothing.
        await choose(number(4));
        await expect(at('.bk-hearing-text')).toContainText('fork on the left');
        await follow(page, () => choose(at('.bk-hearing-press')));
        await expect(at('.bk-hearing-more')).toBeVisible();
        await expect(pips).toHaveAttribute('aria-label', 'Patience: 5 of 5');
        await shot('pressed');

        // A wrong thing shown costs one pip.
        await choose(number(1));
        await choose(at('.bk-hearing-present'));
        await expect(page.locator(`${ROOT} .bk-present-option`).first()).toBeVisible();
        for (const part of ['.bk-present-back', '.bk-present-send']) expect(await wholeInPage(page, part), part).toBe(true);
        await shot('picker');
        expect(await layoutProblems(page)).toEqual([]);
        // With a keyboard, the thing that has the focus never lies under the bar that sticks to the bottom.
        const options = page.locator(`${ROOT} .bk-present-option`);
        await options.first().focus();
        const covered = [];
        for (let left = await options.count(); left > 0; left -= 1) {
            covered.push(...await page.evaluate(() => {
                const node = document.activeElement;
                const box = node.getBoundingClientRect();
                const free = [box.top + 4, box.bottom - 4].every(y => node.contains(document.elementFromPoint(box.left + box.width / 2, y)));
                return node.matches('.bk-present-option') && free ? [] : [node.textContent.trim()];
            }));
            await page.keyboard.press('Tab');
        }
        expect(covered).toEqual([]);
        await press(page, page.locator(`${ROOT} .bk-present-back`), phone);
        await follow(page, () => showEvidence(page, phone, ['item:van-slip']));
        await expect(pips).toHaveAttribute('aria-label', 'Patience: 4 of 5');
        await expect(at('.bk-hearing-notice')).toBeVisible();
        for (const part of ['.bk-hearing-pips', '.bk-hearing-notice', '.bk-hearing-text']) {
            await expect(at(part), `${part} is in view after the picker closes`).toBeInViewport({ ratio: 1 });
        }
        await shot('wrong');

        // The two contradictions break her account.
        await choose(number(4));
        await follow(page, () => showEvidence(page, phone, ['fact:twelfth-place-left-handed']));
        await expect(at('.bk-hearing-broken')).toBeVisible();
        await expect(number(4)).toHaveAttribute('data-bk-broken', 'true');
        await shot('broken');
        // On a desktop the panel starts below the narrator's chin, about 0.15 of the way down him.
        if (!phone) expect(await panelStart(page)).toBeGreaterThan(0.17);
        expect(await layoutProblems(page)).toEqual([]);
        await choose(number(5));
        await follow(page, () => showEvidence(page, phone, ['item:van-slip']));
        await expect(at('.bk-hearing')).toContainText('She squeezed my hand.');
        await expect(at('.bk-hearing-present')).toHaveCount(0);
        await shot('won');
        const plain = page.locator(`${ROOT} .bk-page--choices .bk-plaque-plain`).first();
        for (const theme of ['Neconyan Calico', 'Neconyan Calico Dark']) {
            await useTheme(page, theme);
            for (const [name, accent] of [['default', null], ['Mint Glass', 'rgba(110,231,183,1)'], ['Plum Wine', 'rgba(126,34,206,1)']]) {
                if (accent) await useAccent(page, accent);
                await settleCssTransitions(page);
                await goToChoice(page, plain, phone);
                await settleCssTransitions(page);
                await expect.poll(() => borderContrast(page), { message: `${theme}, ${name}: the card's border` }).toBeGreaterThanOrEqual(3);
                console.info('BORDER', size, theme, name, (await borderContrast(page)).toFixed(2));
            }
        }
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
    });
}
