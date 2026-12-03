/* global document, window */
/* eslint-disable playwright/no-standalone-expect -- Shared assertions run through the Chromium and WebKit fixtures. */
import { expect } from '@playwright/test';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';
import { normalizeCharacterPurrks } from '../src/purrks.js';

const webkitTest = test.extend({ browserName: 'webkit' });
const AFTERMATH = 'Aftermath prompt (optional, one turn after it switches off)';
const seed = normalizeCharacterPurrks({
    enabled: true,
    autoSceneProfileId: 'durable',
    items: [
        { id: 'blush', label: 'Blush', prompt: 'She blushes.', mode: 'keyword', keywords: ['blush'], placement: 'depth', depth: 4, role: 'system', cooldownTurns: 0, negativePrompt: 'Calm.' },
        { id: 'tense', label: 'Tense', prompt: 'Tension.', mode: 'scene', condition: 'when tense', placement: 'system' },
    ],
});

async function openEditor(page, avatar) {
    await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
    await page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar));
        window.purrksEditorOpened = new Promise(resolve => context.eventSource.once(context.eventTypes.CHARACTER_EDITOR_OPENED, () => resolve(true)));
        window.NeconyanShell.openTab('characters', 'characters');
    }, avatar);
    await page.getByRole('button', { name: 'Edit Durable Nova', exact: true }).click();
    await page.evaluate(() => window.purrksEditorOpened);
    const panel = await page.locator('#character_purrks_block').evaluate(node => node.closest('[data-sb-character-editor-panel]').dataset.sbCharacterEditorPanel);
    await page.locator(`[data-sb-character-editor-tab="${panel}"]`).click();
    const block = page.locator('#character_purrks_block');
    await expect(block).toBeVisible();
    return block;
}

async function expandCard(block, id, label) {
    await block.getByRole('button', { name: `Edit ${label}`, exact: true }).click();
    const card = block.locator(`[data-purrk-id="${id}"]`);
    await expect(card.getByRole('button', { name: `Close ${label}`, exact: true })).toBeVisible();
    return card;
}

async function savedPurrks(account) {
    const character = await account.post('/api/characters/get', { avatar_url: account.avatar });
    return character.data.extensions.neconyan_purrks;
}

async function savedItem(account, id) {
    return (await savedPurrks(account)).items.find(item => item.id === id);
}

for (const [runner, engine] of [[test, 'chromium'], [webkitTest, 'webkit']]) {
    for (const phone of [false, true]) {
        runner(`character editor Purrk fields save as you type (${engine}, ${phone ? 'phone' : 'desktop'})`, async ({ app }) => {
            test.setTimeout(engine === 'webkit' ? 360000 : 180000);
            const account = await app.account({ phone, activeConnection: true });
            const seeded = await account.context.request.post('/api/characters/merge-attributes', {
                headers: account.headers,
                data: { avatar: account.avatar, data: { extensions: { neconyan_purrks: seed } } },
            });
            expect(seeded.ok()).toBe(true);
            const page = await account.open({ workspace: false });
            const tap = locator => phone ? locator.tap() : locator.click();
            let block = await openEditor(page, account.avatar);
            const status = page.locator('#sb_character_save_status');

            let card = await expandCard(block, 'blush', 'Blush');
            await card.evaluate(node => { node.purrkTypingProbe = true; });

            // Each field reaches the account while it still has focus.
            const label = card.getByLabel('Label', { exact: true });
            await tap(label);
            await label.press('End');
            await label.pressSequentially(' Pink');
            await expect(card.locator('.neconyan-purrk-label-btn')).toHaveText('Blush Pink');
            await expect.poll(async () => (await savedItem(account, 'blush')).label, { timeout: 15000 }).toBe('Blush Pink');
            await expect(label).toBeFocused();
            await expect(status).toHaveAttribute('data-save-status', 'saved');

            const keywords = card.getByLabel('Keywords (comma-separated)', { exact: true });
            await tap(keywords);
            await keywords.press('End');
            await keywords.pressSequentially(', flustered, ');
            await expect.poll(async () => (await savedItem(account, 'blush')).keywords, { timeout: 15000 }).toEqual(['blush', 'flustered']);
            await expect(keywords).toHaveValue('blush, flustered, ');
            await expect(keywords).toBeFocused();

            // A blank number field is left alone until it is left; whole numbers save as typed.
            const depth = card.getByLabel('@ Depth', { exact: true });
            const depthBadge = card.locator('.neconyan-purrk-badge', { hasText: '@ Depth' });
            await expect(status).toHaveAttribute('data-save-status', 'saved');
            await tap(depth);
            await depth.fill('');
            // Typing marks the editor unsaved at once, so a blank that queued a save would show here.
            await expect(status).toHaveAttribute('data-save-status', 'saved');
            await expect(depth).toHaveValue('');
            await expect(depthBadge).toHaveText('@ Depth 4 (system)');
            expect((await savedItem(account, 'blush')).depth).toBe(4);
            await depth.pressSequentially('12');
            await expect(depthBadge).toHaveText('@ Depth 12 (system)');
            await expect.poll(async () => (await savedItem(account, 'blush')).depth, { timeout: 15000 }).toBe(12);
            await expect(depth).toBeFocused();

            const cooldown = card.getByLabel('Cooldown turns', { exact: true });
            await tap(cooldown);
            await cooldown.fill('3');
            await expect.poll(async () => (await savedItem(account, 'blush')).cooldownTurns, { timeout: 15000 }).toBe(3);
            await expect(cooldown).toBeFocused();

            const prompt = card.getByLabel('Prompt directive', { exact: true });
            await tap(prompt);
            await prompt.press('End');
            await prompt.pressSequentially(' Softly.');
            await expect.poll(async () => (await savedItem(account, 'blush')).prompt, { timeout: 15000 }).toBe('She blushes. Softly.');
            await expect(prompt).toBeFocused();

            const aftermath = card.getByLabel(AFTERMATH, { exact: true });
            await tap(aftermath);
            await aftermath.press('End');
            await aftermath.pressSequentially(' Slowly.');
            await expect.poll(async () => (await savedItem(account, 'blush')).negativePrompt, { timeout: 15000 }).toBe('Calm. Slowly.');
            await expect(aftermath).toBeFocused();
            expect(await card.evaluate(node => node.purrkTypingProbe)).toBe(true);

            // Switching away from the browser tab sends a pending save at once rather than after the usual pause.
            card = await expandCard(block, 'tense', 'Tense');
            const condition = card.getByLabel('Scene trigger condition', { exact: true });
            await tap(condition);
            await condition.press('End');
            await condition.pressSequentially(' or');
            await expect.poll(async () => (await savedItem(account, 'tense')).condition, { timeout: 15000 }).toBe('when tense or');
            await expect(status).toHaveAttribute('data-save-status', 'saved');
            await page.evaluate(() => {
                window.purrksEditSaves = [];
                const send = window.fetch;
                window.fetch = (input, init) => {
                    if (String(input?.url ?? input).includes('/api/characters/edit')) window.purrksEditSaves.push(performance.now());
                    return send(input, init);
                };
                const field = document.activeElement;
                field.value += ' angry';
                field.dispatchEvent(new Event('input', { bubbles: true }));
                window.purrksHiddenAt = performance.now();
                Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
                Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
                document.dispatchEvent(new Event('visibilitychange'));
            });
            await expect.poll(() => page.evaluate(() => window.purrksEditSaves.length), { timeout: 5000 }).toBeGreaterThan(0);
            const delay = await page.evaluate(() => window.purrksEditSaves[0] - window.purrksHiddenAt);
            expect(delay).toBeLessThan(750);
            await expect.poll(async () => (await savedItem(account, 'tense')).condition, { timeout: 15000 }).toBe('when tense or angry');
            await expect(condition).toBeFocused();
            await page.evaluate(() => {
                delete document.visibilityState;
                delete document.hidden;
                document.dispatchEvent(new Event('visibilitychange'));
            });

            // Everything typed is still there after a reload.
            await page.reload();
            block = await openEditor(page, account.avatar);
            card = await expandCard(block, 'blush', 'Blush Pink');
            await expect(card.getByLabel('Label', { exact: true })).toHaveValue('Blush Pink');
            await expect(card.getByLabel('Keywords (comma-separated)', { exact: true })).toHaveValue('blush, flustered');
            await expect(card.getByLabel('@ Depth', { exact: true })).toHaveValue('12');
            await expect(card.getByLabel('Cooldown turns', { exact: true })).toHaveValue('3');
            await expect(card.getByLabel('Prompt directive', { exact: true })).toHaveValue('She blushes. Softly.');
            await expect(card.getByLabel(AFTERMATH, { exact: true })).toHaveValue('Calm. Slowly.');
            const tense = await expandCard(block, 'tense', 'Tense');
            await expect(tense.getByLabel('Scene trigger condition', { exact: true })).toHaveValue('when tense or angry');

            // A redraw while typing keeps the text, the focus and the caret.
            app.provider.mode.hold = MODEL;
            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify({ purrks: [{ label: 'Pout', prompt: 'She pouts.', mode: 'manual', placement: 'depth' }] }) } }] };
            const calls = app.provider.calls.length;
            await tap(block.getByRole('button', { name: 'Generate Purrks', exact: true }));
            await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBeGreaterThan(calls);
            const typing = block.locator('[data-purrk-id="blush"]').getByLabel('Prompt directive', { exact: true });
            await tap(typing);
            await typing.press('End');
            await typing.pressSequentially(' Gently, ');
            await fetch(app.provider.url.replace(/\/v1$/, '/fixture/release'), { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
            await expect(block.locator('[data-purrk-id]')).toHaveCount(3);
            const redrawn = block.locator('[data-purrk-id="blush"]').getByLabel('Prompt directive', { exact: true });
            await expect(redrawn).toHaveValue('She blushes. Softly. Gently, ');
            await expect(redrawn).toBeFocused();
            await page.keyboard.type('quietly.');
            await expect(redrawn).toHaveValue('She blushes. Softly. Gently, quietly.');
            await expect.poll(async () => {
                const purrks = await savedPurrks(account);
                return [purrks.items.length, purrks.items.find(item => item.id === 'blush')?.prompt];
            }, { timeout: 15000 }).toEqual([3, 'She blushes. Softly. Gently, quietly.']);
            await page.close();
        });
    }
}
