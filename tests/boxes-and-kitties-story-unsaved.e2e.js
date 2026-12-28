import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, contrastProblems, layoutProblems, openAccount, openStudioTab, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Typed story settings whose save fails stay where they were typed and say so; Enter or the button saves them later.

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`typed story settings survive a failed save on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone });
        await openKamige(page);
        await beginStory(page, 'Kneading You', phone);
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
        await openStudioTab(page, 'notes', phone);
        const story = page.locator(`${ROOT} [data-bk-group="story"] .bk-story-controls`);
        const status = story.locator('.bk-story-status');
        const words = story.locator('[data-bk-story-pace="targetWords-custom"]');
        const note = story.locator('[data-bk-story-note]');
        const box = story.locator('[data-bk-story-tone-text]');
        const meta = story.locator('.bk-story-tone-meta');
        const mark = input => input.locator('xpath=..').locator('[data-bk-unsaved]');
        await press(page, story.locator('[data-bk-story-tone="comedy"]'), phone);
        await expect(status).toContainText('Saved for this story');
        await press(page, story.locator('[data-bk-story-editor] > summary'), phone);
        await story.locator('[data-bk-story-pace="targetWords"]').selectOption('custom');

        const lost = url => url.pathname.endsWith('/table');
        await page.route(lost, route => route.fulfill({ status: 503, json: { error: 'busy', message: 'The table is busy. Try again.' } }));
        await words.fill('900');
        await words.press('Enter');
        await expect(mark(words)).toHaveText('Not saved yet.');
        await note.fill('more puns');
        await note.press('Enter');
        await expect(mark(note)).toHaveText('Not saved yet.');
        await box.fill('Dry asides.');
        await press(page, story.locator('[data-bk-story-action="save-campaign"]'), phone);
        await expect(status).toHaveText('The table is busy. Try again.');
        await expect(meta).toHaveText(/^Not saved yet · 11\//);
        await expect(words).toHaveValue('900');
        await expect(note).toHaveValue('more puns');
        await expect(box).toHaveValue('Dry asides.');
        await expect(story.locator('[data-bk-story-pace="targetWords"]'), 'the list shows what is saved').toHaveValue('standard');
        expect(await layoutProblems(page)).toEqual([]);
        expect(await contrastProblems(page, { text: ['[data-bk-unsaved]', '.bk-story-tone-meta'] })).toEqual([]);
        await words.scrollIntoViewIfNeeded();
        await screenshot(page, info, `unsaved-words-${size}`);
        await note.scrollIntoViewIfNeeded();
        await screenshot(page, info, `unsaved-note-${size}`);

        await page.unroute(lost);
        const saved = async act => {
            const answer = page.waitForResponse(response => lost(new URL(response.url())) && response.ok());
            await act();
            const response = await answer;
            return { sent: response.request().postDataJSON().story, kept: (await response.json()).state.table.story };
        };
        expect((await saved(() => words.press('Enter'))).sent).toEqual({ targetWords: 900 });
        await expect(mark(words)).toBeHidden();
        const { sent, kept } = await saved(() => note.press('Enter'));
        expect(sent).toEqual({ note: 'more puns' });
        expect(kept).toMatchObject({ targetWords: 900, note: 'more puns' });
        await expect(mark(note)).toBeHidden();
        expect((await saved(() => press(page, story.locator('[data-bk-story-action="save-campaign"]'), phone))).kept).toMatchObject({ targetWords: 900, note: 'more puns', toneInstructions: { comedy: 'Dry asides.' } });
        await expect(meta).toHaveText(/^Custom for this story/);
    });
}
