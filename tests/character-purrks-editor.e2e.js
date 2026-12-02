/* global document, window */
import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function mount(page, items = []) {
    await page.route('http://purrks.test/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<main></main>' });
        if (pathname === '/scripts/creator/assistant.js') {
            return route.fulfill({ contentType: 'text/javascript', body: 'export async function requestCreatorReply() { return "{}"; }' });
        }
        const file = path.resolve(root, 'public', `.${pathname}`);
        if (!file.startsWith(path.join(root, 'public') + path.sep)) return route.abort();
        await route.fulfill({ contentType: 'text/javascript', body: await fs.readFile(file, 'utf8') });
    });
    await page.goto('http://purrks.test/');
    await page.evaluate(async initialItems => {
        const { renderCreatorPurrks } = await import('/scripts/creator/purrks.js');
        const host = document.querySelector('main');
        const workspace = {
            session: { draft: { card: { data: { extensions: { neconyan_purrks: { items: initialItems } } } } } },
            status() {},
            edit(operation, redraw) {
                operation(this.session.draft);
                if (redraw) this.render();
                return true;
            },
            render() { host.replaceChildren(); renderCreatorPurrks(this, host); },
            run: action => action(),
        };
        window.purrksWorkspace = workspace;
        workspace.render();
    }, items);
}

async function items(page) {
    return page.evaluate(() => window.purrksWorkspace.session.draft.card.data.extensions.neconyan_purrks.items);
}

test('Catelier adds and edits a blank Purrk and exposes its trigger inputs', async ({ page }) => {
    await mount(page);
    await page.getByRole('button', { name: '+ Add Purrk', exact: true }).click();
    await expect(page.locator('.neconyan-purrk-card')).toHaveCount(1);
    await page.getByLabel('Label', { exact: true }).fill('Rain cloak');
    await page.getByLabel('Prompt directive', { exact: true }).fill('Wear the oilskin coat.');
    // Typing saves at once and renames the card in place, without replacing the field being typed into.
    await expect(page.locator('.neconyan-purrk-label-btn')).toHaveText('Rain cloak');
    await expect(page.locator('.neconyan-purrk-toggle')).toHaveAttribute('aria-label', 'Enable Rain cloak');
    await expect(page.getByLabel('Prompt directive', { exact: true })).toBeFocused();
    expect((await items(page))[0]).toMatchObject({ label: 'Rain cloak', prompt: 'Wear the oilskin coat.' });
    await page.getByLabel('Activation mode').selectOption('keyword');
    const keywords = page.getByLabel('Keywords (comma-separated)', { exact: true });
    await keywords.fill('rain, storm, ');
    await expect(keywords).toBeFocused();
    await expect(keywords).toHaveValue('rain, storm, ');
    expect((await items(page))[0]).toMatchObject({ label: 'Rain cloak', prompt: 'Wear the oilskin coat.', keywords: ['rain', 'storm'] });
    await page.getByLabel('Activation mode').selectOption('scene');
    const condition = page.getByLabel('Scene trigger condition (when Scene AI switches this on)', { exact: true });
    await condition.fill('When rain starts');
    await expect(condition).toBeFocused();
    expect((await items(page))[0].condition).toBe('When rain starts');
});

test('Purrk text fields open the fullscreen editor and save what was typed there', async ({ page }) => {
    await mount(page, [{ id: 'rain', label: 'Rain cloak', prompt: 'Wear the coat.' }]);
    await page.getByRole('button', { name: 'Rain cloak', exact: true }).click();
    for (const label of ['Label', 'Prompt directive', 'Aftermath prompt (optional, used for one turn after it switches off)']) {
        await expect(page.getByRole('button', { name: `Expand ${label}`, exact: true })).toBeVisible();
    }
    const directive = page.locator('.neconyan-purrk-card textarea').first();
    await expect(directive).toHaveAccessibleName('Prompt directive');
    await page.getByRole('button', { name: 'Expand Prompt directive', exact: true }).click();
    const editor = page.locator('.creator-fullscreen .creator-expanded-input');
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue('Wear the coat.');
    await editor.fill('Wear the oilskin coat.\nKeep the hood up.');
    // The field mirrors the editor while it is open, and the Purrk saves as it is typed.
    await expect(directive).toHaveValue('Wear the oilskin coat.\nKeep the hood up.');
    expect((await items(page))[0].prompt).toBe('Wear the oilskin coat.\nKeep the hood up.');
    await page.locator('.creator-fullscreen').getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.locator('.creator-fullscreen')).toHaveCount(0);
    expect((await items(page))[0].prompt).toBe('Wear the oilskin coat.\nKeep the hood up.');
    await expect(page.getByLabel('Prompt directive', { exact: true })).toBeFocused();

    await page.getByRole('button', { name: 'Expand Label', exact: true }).click();
    await editor.fill('Storm cloak');
    await editor.press('Enter');
    await expect(page.locator('.creator-fullscreen')).toHaveCount(0);
    expect((await items(page))[0].label).toBe('Storm cloak');
    await expect(page.locator('.neconyan-purrk-label-btn')).toHaveText('Storm cloak');

    await page.getByLabel('Activation mode').selectOption('keyword');
    await page.getByRole('button', { name: 'Expand Keywords (comma-separated)', exact: true }).click();
    await editor.fill('rain, storm');
    await editor.press('Enter');
    await expect(page.locator('.creator-fullscreen')).toHaveCount(0);
    expect((await items(page))[0].keywords).toEqual(['rain', 'storm']);
});

test('Purrk number fields save whole values as typed and settle blank ones when left', async ({ page }) => {
    await mount(page, [{ id: 'rain', label: 'Rain cloak', prompt: 'Wear the coat.', placement: 'depth', depth: 4 }]);
    await page.getByRole('button', { name: 'Rain cloak', exact: true }).click();
    const depth = page.getByLabel('@ Depth', { exact: true });
    const badge = page.locator('.neconyan-purrk-badge', { hasText: '@ Depth' });
    await depth.fill('');
    // A blank value mid-typing stays blank on screen and leaves the saved depth alone.
    await expect(depth).toHaveValue('');
    await expect(depth).toBeFocused();
    expect((await items(page))[0].depth).toBe(4);
    await depth.pressSequentially('12');
    await expect(badge).toHaveText('@ Depth 12 (system)');
    await expect(depth).toBeFocused();
    expect((await items(page))[0].depth).toBe(12);

    const cooldown = page.getByLabel('Cooldown turns', { exact: true });
    await cooldown.fill('99');
    expect((await items(page))[0].cooldownTurns).toBe(50);
    await expect(cooldown).toHaveValue('99');
    await cooldown.blur();
    await expect(cooldown).toHaveValue('50');

    await depth.fill('');
    await depth.blur();
    await expect(depth).toHaveValue('0');
    await expect(badge).toHaveText('@ Depth 0 (system)');
    expect((await items(page))[0].depth).toBe(0);

    await depth.fill('7');
    await depth.fill('');
    // Switching to another app blurs the window but keeps the field focused, so the blank stays.
    await depth.dispatchEvent('blur');
    await expect(depth).toHaveValue('');
    // A redraw keeps the blank on screen, and leaving the redrawn field settles it as before.
    await page.evaluate(async () => {
        const { renderCreatorPurrks } = await import('/scripts/creator/purrks.js');
        const fresh = document.createElement('main');
        renderCreatorPurrks(window.purrksWorkspace, fresh);
        document.querySelector('main').replaceWith(fresh);
    });
    await expect(depth).toHaveValue('');
    await depth.focus();
    await depth.blur();
    await expect(depth).toHaveValue('0');
    await expect(badge).toHaveText('@ Depth 0 (system)');
    expect((await items(page))[0].depth).toBe(0);
});

test('clearing the label of a blank Purrk keeps its name until something is typed', async ({ page }) => {
    await mount(page);
    await page.getByRole('button', { name: '+ Add Purrk', exact: true }).click();
    const label = page.getByLabel('Label', { exact: true });
    await label.fill('');
    await expect(label).toHaveValue('');
    await expect(label).toBeFocused();
    expect((await items(page))[0].label).toBe('New Purrk');
    await expect(page.locator('.neconyan-purrk-label-btn')).toHaveText('New Purrk');
    await label.pressSequentially('Mist');
    expect((await items(page))[0].label).toBe('Mist');
    await expect(page.locator('.neconyan-purrk-label-btn')).toHaveText('Mist');
});

test('deleting the middle Purrk leaves subsequent edits on the right item', async ({ page }) => {
    await mount(page, ['one', 'two', 'three'].map(id => ({ id, label: id, prompt: id })));
    await page.getByRole('button', { name: 'two', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Purrk' }).click();
    await expect(page.locator('.neconyan-purrk-card')).toHaveCount(2);
    await page.getByRole('button', { name: 'three', exact: true }).click();
    await page.getByLabel('Prompt directive', { exact: true }).fill('Updated third');
    expect((await items(page)).map(item => [item.id, item.prompt])).toEqual([['one', 'one'], ['three', 'Updated third']]);
});
