/* global localStorage */
/* eslint-disable playwright/no-standalone-expect -- Shared assertions run through the Chromium and WebKit fixtures. */
import { expect } from '@playwright/test';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';

const webkitTest = test.extend({ browserName: 'webkit' });
const AFTERMATH = 'Aftermath prompt (optional, used for one turn after it switches off)';

async function recoveredPurrk(page) {
    return page.evaluate(async () => {
        const raw = localStorage.getItem('neconyan.creator.recovery:default-user');
        if (!raw) return null;
        const { unpackCreatorDraft } = await import('/scripts/creator/draft-pack.js');
        const draft = unpackCreatorDraft(JSON.parse(raw).draft);
        return { draftId: draft.id, ...draft.card?.data?.extensions?.neconyan_purrks?.items?.[0] };
    });
}

async function openCatelier(page) {
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    return page.locator('#sb_character_creator_panel');
}

async function openPurrk(creator, tap) {
    await tap(creator.locator('.creator-sections').getByRole('button', { name: 'Prompts', exact: true }));
    const card = creator.locator('.neconyan-purrk-card').first();
    if (!await card.locator('.neconyan-purrk-details').isVisible()) await tap(card.getByRole('button', { name: 'Edit', exact: true }));
    await expect(card.locator('.neconyan-purrk-details')).toBeVisible();
    return card;
}

for (const [runner, engine] of [[test, 'chromium'], [webkitTest, 'webkit']]) {
    for (const phone of [false, true]) {
        runner(`Catelier Purrk fields keep text typed without leaving the field (${engine}, ${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
            test.setTimeout(engine === 'webkit' ? 360000 : 180000);
            const account = await app.account({ phone, activeConnection: true });
            const page = await account.open({ workspace: false });
            const tap = locator => (phone ? locator.tap() : locator.click());
            let creator = await openCatelier(page);
            await tap(creator.getByRole('button', { name: 'Create a character', exact: true }));
            await creator.getByLabel('Display name', { exact: true }).fill('Purrk Mira');
            await tap(creator.locator('.creator-sections').getByRole('button', { name: 'Prompts', exact: true }));
            await tap(creator.getByRole('button', { name: '+ Add Purrk', exact: true }));
            let card = await openPurrk(creator, tap);

            // Text typed into a field that still has focus reaches the browser's recovery copy within moments.
            const prompt = card.getByLabel('Prompt directive', { exact: true });
            await tap(prompt);
            await prompt.pressSequentially('Blush when complimented.');
            await expect(prompt).toBeFocused();
            await expect.poll(async () => (await recoveredPurrk(page))?.prompt).toBe('Blush when complimented.');

            // The caption follows the label as it is typed, without redrawing the field.
            const label = card.getByLabel('Label', { exact: true });
            await tap(label);
            await label.evaluate(node => { node.purrkTypingProbe = true; });
            await label.fill('');
            await label.pressSequentially('Blush');
            await expect(card.locator('.neconyan-purrk-label-btn')).toHaveText('Blush');
            await expect(label).toBeFocused();
            expect(await label.evaluate(node => node.purrkTypingProbe === true)).toBe(true);

            await card.getByLabel('Activation mode').selectOption('keyword');
            const keywords = card.getByLabel('Keywords (comma-separated)', { exact: true });
            await tap(keywords);
            await keywords.pressSequentially('blush, flustered, ');
            await expect(keywords).toHaveValue('blush, flustered, ');
            await expect(keywords).toBeFocused();

            // A blank depth mid-typing stays blank on screen; the next whole number saves.
            const depth = card.getByLabel('@ Depth', { exact: true });
            const badge = card.locator('.neconyan-purrk-badge', { hasText: '@ Depth' });
            await tap(depth);
            await depth.fill('');
            await expect(depth).toHaveValue('');
            await expect(badge).toHaveText('@ Depth 4 (system)');
            await depth.pressSequentially('12');
            await expect(badge).toHaveText('@ Depth 12 (system)');
            await expect(depth).toBeFocused();
            const cooldown = card.getByLabel('Cooldown turns', { exact: true });
            await tap(cooldown);
            await cooldown.fill('3');

            const aftermath = card.getByLabel(AFTERMATH, { exact: true });
            await tap(aftermath);
            await aftermath.pressSequentially('Calm down slowly.');
            await expect.poll(async () => (await recoveredPurrk(page))?.negativePrompt).toBe('Calm down slowly.');

            // One Undo takes back the whole run of typing in a field, as it does in other Catelier fields, and only that run,
            // even when its first key (a space the draft trims away) changed nothing.
            await tap(prompt);
            await prompt.press('End');
            await prompt.pressSequentially(' Then hide.');
            await expect.poll(async () => (await recoveredPurrk(page))?.prompt).toBe('Blush when complimented. Then hide.');
            const undo = creator.locator('[data-creator-undo]').first();
            await undo.scrollIntoViewIfNeeded();
            await tap(undo);
            card = await openPurrk(creator, tap);
            await expect(card.getByLabel('Prompt directive', { exact: true })).toHaveValue('Blush when complimented.');
            await expect(card.getByLabel(AFTERMATH, { exact: true })).toHaveValue('Calm down slowly.');
            await tap(creator.locator('[data-creator-redo]').first());
            card = await openPurrk(creator, tap);
            await expect(card.getByLabel('Prompt directive', { exact: true })).toHaveValue('Blush when complimented. Then hide.');

            // Typed last and never left: the recovery copy and the account copy hold it, so a reload keeps it.
            await tap(prompt);
            await prompt.press('End');
            await prompt.pressSequentially(' Look away.');
            await expect(prompt).toBeFocused();
            await expect.poll(() => recoveredPurrk(page)).toMatchObject({ label: 'Blush', keywords: ['blush', 'flustered'], depth: 12, cooldownTurns: 3,
                prompt: 'Blush when complimented. Then hide. Look away.', negativePrompt: 'Calm down slowly.' });
            const { draftId } = await recoveredPurrk(page);
            await expect.poll(async () => (await account.post('/api/creator/get', { id: draftId })).draft?.card?.data?.extensions?.neconyan_purrks?.items?.[0]?.prompt)
                .toBe('Blush when complimented. Then hide. Look away.');
            await expect(prompt).toBeFocused();

            await page.reload();
            await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
            await page.locator('#sb_character_tab_creator').waitFor({ state: 'attached' });
            creator = page.locator('#sb_character_creator_panel');
            if (!await creator.isVisible()) creator = await openCatelier(page);
            await tap(creator.getByRole('button', { name: 'Purrk Mira', exact: true }).first());
            card = await openPurrk(creator, tap);
            await expect(card.locator('.neconyan-purrk-label-btn')).toHaveText('Blush');
            await expect(card.getByLabel('Label', { exact: true })).toHaveValue('Blush');
            await expect(card.getByLabel('Keywords (comma-separated)', { exact: true })).toHaveValue('blush, flustered');
            await expect(card.getByLabel('@ Depth', { exact: true })).toHaveValue('12');
            await expect(card.getByLabel('Cooldown turns', { exact: true })).toHaveValue('3');
            await expect(card.getByLabel(AFTERMATH, { exact: true })).toHaveValue('Calm down slowly.');
            await expect(card.getByLabel('Prompt directive', { exact: true })).toHaveValue('Blush when complimented. Then hide. Look away.');

            // An AI run that finishes mid-typing redraws Catelier: the field keeps the text as typed, focus and caret.
            app.provider.mode.hold = MODEL;
            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify({ purrks: [{ label: 'Pout', prompt: 'She pouts.', mode: 'manual', placement: 'depth' }] }) } }] };
            const calls = app.provider.calls.length;
            await tap(creator.getByRole('button', { name: 'Generate Purrks with AI', exact: true }));
            await expect.poll(() => app.provider.calls.length).toBeGreaterThan(calls);
            const typing = card.getByLabel('Prompt directive', { exact: true });
            await tap(typing);
            await typing.press('End');
            await typing.pressSequentially(' Slowly, ');
            await fetch(app.provider.url.replace(/\/v1$/, '/fixture/release'), { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
            await expect(creator.locator('.neconyan-purrk-card')).toHaveCount(2);
            await expect(card.getByLabel('Prompt directive', { exact: true })).toHaveValue('Blush when complimented. Then hide. Look away. Slowly, ');
            await expect(card.getByLabel('Prompt directive', { exact: true })).toBeFocused();
            await page.keyboard.type('quietly.');
            await expect(card.getByLabel('Prompt directive', { exact: true })).toHaveValue('Blush when complimented. Then hide. Look away. Slowly, quietly.');
            await expect.poll(async () => (await recoveredPurrk(page))?.prompt).toBe('Blush when complimented. Then hide. Look away. Slowly, quietly.');
        });
    }
}
