/* global document, getComputedStyle, window */
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, chooseBest, layoutProblems, openAccount, openMode, playToEnd, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// The spoken line is words only: a pill beside the reroll control, one text field, a plain reason
// when the line is not speech, and the plaque tap still decides what happens.

const KEYBOARD_VIEWPORT_HEIGHT = 852 - 336;
const STAGE_REASON = 'Stage directions such as *this* are not speech.';

async function playOneTurn(page, phone) {
    const before = await page.locator(`${ROOT} .bk-story .bk-entry`).count();
    await chooseBest(page, phone);
    await expect.poll(() => page.locator(`${ROOT} .bk-story .bk-entry`).count(), { timeout: 30000 }).toBeGreaterThan(before);
    await waitForChoices(page);
}

async function setSpeechControl(page, phone, value) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='plaques.speech'] .bk-studio-segment[data-bk-value='${value}']`), phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-speech', value);
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
}

function keyboard(page, height) {
    return page.evaluate(height => {
        if (height) Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => height });
        else delete window.visualViewport.height;
        window.visualViewport.dispatchEvent(new window.Event('resize'));
    }, height);
}

test('a phone player adds a spoken line from a sheet above the keyboard', async ({ app }, info) => {
    test.setTimeout(300000);
    const phone = true;
    const { page } = await openAccount(app, { phone });
    await openMode(page);
    await beginCampaign(page, { phone, name: 'Robin Vale', tier: 'alley-cat', length: 'short' });

    // One tap on a plaque still plays a turn without any line.
    await playOneTurn(page, phone);
    await expect(page.locator(`${ROOT} .bk-story .bk-spoken`)).toHaveCount(0);

    const pill = page.locator(`${ROOT} .bk-reroll-row .bk-say-pill`);
    await expect(pill).toBeVisible();
    expect((await pill.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await screenshot(page, info, 'phone-speech-pill');

    await press(page, pill, phone);
    const sheet = page.locator(`${ROOT} dialog.popup.bk-say-sheet`);
    await expect(sheet).toBeVisible();
    expect(await sheet.evaluate(node => node.open && node.matches(':modal'))).toBe(true);
    const input = sheet.locator('#bk-say-input');
    await expect(input).toBeFocused();
    expect(await page.locator(`${ROOT} input#bk-say-input`).count()).toBe(1);
    expect(parseFloat(await input.evaluate(node => getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
    await expect(input).toHaveAttribute('maxlength', '280');
    await expect(input).toHaveAttribute('enterkeyhint', 'done');
    // The plaques cannot be pressed while the sheet is open.
    expect(await page.evaluate(() => {
        const plaque = document.querySelector('#bk-root .bk-plaques .bk-plaque');
        const box = plaque.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return Boolean(hit && plaque.contains(hit));
    })).toBe(false);

    // The keyboard rises: the host keeps the sheet and its field above it.
    await keyboard(page, KEYBOARD_VIEWPORT_HEIGHT);
    await expect(sheet).toHaveAttribute('data-sb-keyboard-adjusted', 'true', { timeout: 5000 });
    const above = await page.evaluate(limit => {
        const dialog = document.querySelector('#bk-root dialog.bk-say-sheet');
        const field = dialog.querySelector('#bk-say-input').getBoundingClientRect();
        const done = dialog.querySelector('.bk-say-done').getBoundingClientRect();
        return { field: field.bottom <= limit, done: done.bottom <= limit, zoom: window.visualViewport.scale };
    }, KEYBOARD_VIEWPORT_HEIGHT);
    expect(above).toEqual({ field: true, done: true, zoom: 1 });

    await input.fill('*grins* Evening, all.');
    await expect(sheet.locator('#bk-say-reason')).toHaveText(STAGE_REASON);
    await expect(sheet.locator('.bk-say-done')).toBeDisabled();
    await expect(input).toHaveValue('*grins* Evening, all.');
    await screenshot(page, info, 'phone-speech-stopped');

    await input.fill('Evening, all. Nothing to see here.');
    await expect(sheet.locator('#bk-say-reason')).toBeHidden();
    await expect(sheet.locator('.bk-say-count')).toHaveText(`${280 - 'Evening, all. Nothing to see here.'.length} left`);
    await expect(sheet.locator('.bk-say-done')).toBeEnabled();
    await screenshot(page, info, 'phone-speech-sheet');
    // Enter closes the field and never sends.
    const entries = await page.locator(`${ROOT} .bk-story .bk-entry`).count();
    await input.press('Enter');
    await expect(sheet).toHaveCount(0);
    await keyboard(page, 0);
    await expect(page.locator(`${ROOT} .bk-story .bk-entry`)).toHaveCount(entries);

    const chip = page.locator(`${ROOT} .bk-say-chip`);
    await expect(chip).toContainText('You will say:');
    await expect(chip.locator('.bk-say-chip-line')).toHaveText('\u2018Evening, all. Nothing to see here.\u2019');
    await expect(pill).toHaveCount(0);
    await settleCssTransitions(page);
    expect(await layoutProblems(page)).toEqual([]);
    await screenshot(page, info, 'phone-speech-chip');

    await playOneTurn(page, phone);
    const spoken = page.locator(`${ROOT} .bk-story .bk-entry .bk-spoken`).last();
    await expect(spoken.locator('.bk-spoken-name')).toHaveText('Robin Vale:');
    await expect(spoken.locator('.bk-spoken-line')).toHaveText('\u2018Evening, all. Nothing to see here.\u2019');
    // The line is drawn before the narration of its turn.
    expect(await spoken.evaluate(node => {
        const narration = node.closest('.bk-entry').querySelector('.bk-narration');
        return !narration || Boolean(node.compareDocumentPosition(narration) & 4);
    })).toBe(true);
    await expect(page.locator(`${ROOT} .bk-say-chip`)).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-say-pill`)).toBeVisible();
    await spoken.scrollIntoViewIfNeeded();
    await screenshot(page, info, 'phone-speech-story');

    // Hidden in Table Studio removes the pill; the bar choice keeps the pill on phones.
    await setSpeechControl(page, phone, 'hidden');
    await expect(page.locator(`${ROOT} .bk-say-pill`)).toHaveCount(0);
    await setSpeechControl(page, phone, 'bar');
    await expect(page.locator(`${ROOT} .bk-say-pill`)).toBeVisible();
    await expect(page.locator(`${ROOT} .bk-say-bar`)).toHaveCount(0);
    await setSpeechControl(page, phone, 'pill');
});

test('a desktop player writes in place, and the line reaches the Chronicle', async ({ app }, info) => {
    test.setTimeout(480000);
    const phone = false;
    const { page } = await openAccount(app, { phone });
    await openMode(page);
    await beginCampaign(page, { phone, name: 'Robin Vale', tier: 'alley-cat', length: 'short' });

    const pill = page.locator(`${ROOT} .bk-reroll-row .bk-say-pill`);
    await pill.click();
    const bar = page.locator(`${ROOT} .bk-say-bar`);
    await expect(bar).toBeVisible();
    await expect(page.locator(`${ROOT} dialog.bk-say-sheet`)).toHaveCount(0);
    const input = bar.locator('#bk-say-input');
    await expect(input).toBeFocused();
    await input.fill('[draws sword] Stand back!');
    await expect(bar.locator('#bk-say-reason')).toHaveText('Brackets are not speech. Say the words only.');
    await expect(bar.locator('.bk-say-done')).toBeDisabled();
    // A stopped line cannot be sent with a plaque either.
    const entries = await page.locator(`${ROOT} .bk-story .bk-entry`).count();
    await page.locator(`${ROOT} .bk-plaques .bk-plaque:not(.bk-offer)`).first().click();
    await expect(page.locator(`${ROOT} .bk-story .bk-entry`)).toHaveCount(entries);
    await expect(input).toHaveValue('[draws sword] Stand back!');
    await screenshot(page, info, 'desktop-speech-stopped');

    // Typing digits in the field never picks a plaque.
    await input.fill('Stand back, all 3 of you!');
    await expect(page.locator(`${ROOT} .bk-story .bk-entry`)).toHaveCount(entries);
    await input.press('Enter');
    await expect(bar).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-say-chip-line`)).toHaveText('\u2018Stand back, all 3 of you!\u2019');
    await screenshot(page, info, 'desktop-speech-chip');

    // Clear drops the line; Edit brings the field back with it.
    await page.locator(`${ROOT} .bk-say-chip .bk-say-clear`).click();
    await expect(page.locator(`${ROOT} .bk-say-chip`)).toHaveCount(0);
    await pill.click();
    await bar.locator('#bk-say-input').fill('Stand back, all of you!');
    await bar.locator('.bk-say-done').click();
    await page.locator(`${ROOT} .bk-say-chip .bk-say-edit`).click();
    await expect(bar.locator('#bk-say-input')).toHaveValue('Stand back, all of you!');
    await bar.locator('#bk-say-input').press('Enter');

    await playOneTurn(page, phone);
    await expect(page.locator(`${ROOT} .bk-story .bk-spoken-line`).last()).toHaveText('\u2018Stand back, all of you!\u2019');
    await settleCssTransitions(page);
    expect(await layoutProblems(page)).toEqual([]);
    await screenshot(page, info, 'desktop-speech-story');

    // The bar look keeps the field open beside the reroll control on wide screens.
    await setSpeechControl(page, phone, 'bar');
    await expect(page.locator(`${ROOT} .bk-reroll-row .bk-say-bar #bk-say-input`)).toBeVisible();
    await expect(page.locator(`${ROOT} .bk-say-pill`)).toHaveCount(0);
    await screenshot(page, info, 'desktop-speech-bar');
    await setSpeechControl(page, phone, 'hidden');
    await expect(page.locator(`${ROOT} :is(.bk-say-pill, .bk-say-bar, .bk-say-chip)`)).toHaveCount(0);
    await setSpeechControl(page, phone, 'pill');

    await playToEnd(page, { phone });
    const ending = page.locator(`${ROOT} .bk-ending`);
    await expect(ending).toBeVisible({ timeout: 30000 });
    await ending.locator('.bk-open-chronicle').click();
    const chronicle = page.locator(`${ROOT} .bk-chronicle`);
    await expect(chronicle).toBeVisible();
    await expect(chronicle.locator('.bk-chronicle-entry', { hasText: '\u2018Stand back, all of you!\u2019' })).toHaveCount(1);
    await screenshot(page, info, 'desktop-speech-chronicle');
});
