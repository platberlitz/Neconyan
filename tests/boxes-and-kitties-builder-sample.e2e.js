/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, LIVE_SETTINGS, PART_VALUES, build, buildFile, gate, importBuild, openBuild, openTab, scripted } from './boxes-and-kitties-builder-e2e-fixture.js';

// 'Write a sample opening' (plan 1.6) with a mocked provider: the button on the Opening card writes
// the first scene with the campaign opening step, the bar and the card say it is being written, and
// the scene comes back as a suggestion on the card, with the stand-in said plainly. 'Use suggestion'
// keeps it as the build's opening, and the direction stays as written.

test.describe.configure({ mode: 'serial' });

/** The box head under the sticky tab row, with the start of the scene. */
const showHead = locator => locator.evaluate(node => {
    node.scrollIntoView({ block: 'start' });
    let box = node.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    (box ?? document.scrollingElement).scrollTop -= 150;
});

for (const device of ['phone', 'desktop']) {
    test(`write a sample opening for a campaign build on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const hold = gate(['sample-opening']);
        const provider = scripted({ gate: hold });
        app.provider.mode.reply = provider.reply;
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        await openMode(page);
        const title = `Hedge Gate ${device}`;
        const made = await importBuild(page, buildFile(title, { complete: true }));
        await openBuild(page, title, phone);
        await openTab(page, 'opening', phone);
        const card = page.locator(`${BUILDER} [data-bk-bld-card='opening']`);
        const sample = card.locator('.bk-bld-sample');
        await expect(sample).toBeVisible();
        await expect(sample).toHaveText('Write a sample opening');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await card.scrollIntoViewIfNeeded();
        await screenshot(page, info, `after-${device}-builder-sample-opening-button`);

        // Pressed: the bar and the card say it is being written.
        await press(page, sample, phone);
        await hold.reached();
        await expect(page.locator(`${BUILDER} .bk-bld-progress`)).toHaveText('Writing a sample opening...');
        await expect(card.locator('.bk-bld-card-state')).toHaveText('Being written now...');
        await expect(sample).toBeDisabled();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-sample-opening-progress`);
        hold.release();

        // The scene comes back beside the card and takes focus; the part itself is unchanged.
        const suggestion = card.locator('.bk-bld-suggest');
        await expect(suggestion).toBeVisible({ timeout: 60000 });
        await expect(suggestion).toBeFocused();
        await expect(suggestion.locator('.bk-bld-item-title')).toHaveText('Sample opening');
        await expect(suggestion.locator('.bk-bld-suggest-text')).toContainText('Dusk settles over the hedge gate');
        await expect(suggestion.locator('.bk-bld-suggest-text')).toContainText('Sir Hesketh Marr stands close by');
        await expect(suggestion.locator('.bk-bld-suggest-text')).not.toContainText(PART_VALUES.opening.direction);
        await expect(suggestion).toContainText('No persona is chosen, so your character is written as \'you\'.');
        await expect(suggestion).not.toContainText('What changed');
        await expect(page.locator(`${BUILDER} .bk-bld-bar-note`).first()).toHaveText('A sample opening is waiting on the Opening card.');
        expect((await build(page, made.id)).parts.opening.value).toEqual({ ...PART_VALUES.opening, pinned: null });
        expect(provider.seen).toContain('sample-opening');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await showHead(suggestion);
        await screenshot(page, info, `after-${device}-builder-sample-opening-suggestion`);

        // 'Use suggestion' keeps the scene as the build's opening; the direction stays as written.
        await press(page, suggestion.locator('.bk-bld-use'), phone);
        await expect(suggestion).toHaveCount(0);
        await expect.poll(async () => (await build(page, made.id)).parts.opening.value.pinned?.text ?? '').toMatch(/^Dusk settles over the hedge gate/);
        expect((await build(page, made.id)).parts.opening.value.direction).toBe(PART_VALUES.opening.direction);
    });
}
