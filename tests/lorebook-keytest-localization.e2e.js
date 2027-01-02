/* global globalThis, document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const entry = (uid, fields) => ({
    uid,
    keysecondary: ['Settings'],
    content: 'Harbour notes.',
    constant: false,
    selective: true,
    selectiveLogic: 0,
    disable: false,
    order: 100 - uid,
    position: 0,
    ...fields,
});

async function expectLocalizerSettled(page, id, source, expected) {
    await page.evaluate(({ probeId, text }) => {
        const probe = document.createElement('span');
        probe.id = probeId;
        probe.textContent = text;
        document.body.append(probe);
    }, { probeId: id, text: source });
    await expect(page.locator(`#${id}`)).toHaveText(expected);
}

for (const { name, phone } of [
    { name: 'desktop', phone: false },
    { name: 'phone', phone: true },
]) {
    test(`Lorebook Test keys preserves sample text, excerpts and highlights in German on ${name}`, async ({ app }) => {
        test.setTimeout(240000);
        const account = await app.account({
            phone,
            seedConversation: false,
            configureSettings(saved) {
                saved.firstRun = false;
                saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
            },
        });
        await account.context.addInitScript(() => globalThis.localStorage.setItem('language', 'de-de'));
        await account.post('/api/worldinfo/edit', {
            name: 'Harbour book',
            data: {
                entries: {
                    0: entry(0, { comment: 'Keytest entry', key: ['Default'] }),
                    1: entry(1, { comment: 'Mixed segment entry', key: ['alpha'] }),
                },
            },
        });

        const page = await account.open({ workspace: false });
        await page.locator('#preloader').waitFor({ state: 'detached', timeout: 90000 });
        await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
        await expectLocalizerSettled(page, 'keytest-l10n-probe', 'Default', 'Standard');

        await page.evaluate(() => window.NeconyanShell.openTab('characters', 'world-info'));
        await page.locator('.neconyan-lorebook-book-open').filter({ hasText: 'Harbour book' }).click();
        await page.locator('#world_popup_entries_list button.inline-drawer-toggle').first().waitFor({ state: 'visible' });
        await page.evaluate(() => window.toastr?.remove());

        const keytest = uid => page.locator(phone
            ? `#world_popup_entries_list .world_entry[uid="${uid}"] .neconyan-entry-editor .neco-lore-keytest`
            : '#world_popup_editor_host .neconyan-entry-editor .neco-lore-keytest');

        await page.locator('#world_popup_entries_list .world_entry[uid="0"] button.inline-drawer-toggle').click();
        const kt0 = keytest(0);
        const summary0 = kt0.locator('> summary');
        const sample0 = kt0.locator('textarea[data-neco-keytest="sample"]');
        const preview0 = kt0.locator('.neco-lore-keytest-preview');

        await summary0.click();
        await expect(summary0).toHaveText('Schlüssel testen', { useInnerText: true });
        await expect(summary0.locator('.neco-lore-keytest-warning')).toBeHidden();
        await expect(summary0).toHaveAttribute('title', 'Schlüssel anhand eines Beispieltexts testen');
        await expect(sample0).toHaveAttribute('placeholder', 'Beispieltext eingeben...');
        await expect(preview0).toHaveAttribute('aria-label', 'Hervorgehobene Treffer');

        // Phase A: exact single-word match & excerpt on uid="0".
        await sample0.fill('Default');
        await expect(preview0).toBeVisible();
        await expect(preview0.locator('mark.neco-lore-mark-primary')).toBeVisible();
        await expectLocalizerSettled(page, 'keytest-l10n-probe-a', 'Default', 'Standard');

        const defaultRow0 = kt0.locator('.neco-lore-keytest-row').filter({ has: page.locator('code', { hasText: 'Default' }) });
        await expect(defaultRow0.locator('q.neco-lore-keytest-excerpt')).toHaveText('Default');
        await expect(defaultRow0.locator('code')).toHaveText('Default');
        await expect(defaultRow0.locator('.neco-lore-chip')).toHaveText('Primär');
        await expect(preview0).toHaveText('Default');
        await expect(preview0.locator('mark.neco-lore-mark-primary')).toHaveText('Default');
        await expect(preview0).toHaveAttribute('aria-label', 'Hervorgehobene Treffer');

        // The verdict names the logic as the Logic menu does.
        const logicMenu = page.locator(phone
            ? '#world_popup_entries_list .world_entry[uid="0"] select[name="entryLogicType"]'
            : '#world_popup_editor_host select[name="entryLogicType"]');
        await expect(logicMenu.locator('option:checked')).toHaveText('UND EINES');
        await expect(kt0.locator('.neco-lore-keytest-verdict')).toHaveText('Würde nicht eingefügt – bei „UND EINES“ passt kein Sekundärschlüssel zu diesem Beispieltext.');

        // Phase B: secondary match & excerpt on uid="0".
        await sample0.fill('Settings');
        await expect(preview0.locator('mark.neco-lore-mark-secondary')).toBeVisible();
        await expectLocalizerSettled(page, 'keytest-l10n-probe-b', 'Settings', 'Einstellungen');

        const settingsRow0 = kt0.locator('.neco-lore-keytest-row').filter({ has: page.locator('code', { hasText: 'Settings' }) });
        await expect(settingsRow0.locator('q.neco-lore-keytest-excerpt')).toHaveText('Settings');
        await expect(settingsRow0.locator('.neco-lore-chip')).toHaveText('Sekundär · UND EINES');
        await expect(preview0.locator('mark.neco-lore-mark-secondary')).toHaveText('Settings');

        // Phase C: unmatched bare Text node between <mark> elements on uid="1".
        await page.locator('#world_popup_entries_list .world_entry[uid="1"] button.inline-drawer-toggle').click();
        const kt1 = keytest(1);
        const sample1 = kt1.locator('textarea[data-neco-keytest="sample"]');
        const preview1 = kt1.locator('.neco-lore-keytest-preview');

        await kt1.locator('> summary').click();
        await sample1.fill('alpha Default Settings');
        await expect(preview1.locator('mark.neco-lore-mark-secondary')).toBeVisible();
        await expectLocalizerSettled(page, 'keytest-l10n-probe-c', 'Default', 'Standard');

        await expect(preview1).toHaveText('alpha Default Settings');
        await expect(preview1.locator('mark.neco-lore-mark-primary')).toHaveText('alpha');
        await expect(preview1.locator('mark.neco-lore-mark-secondary')).toHaveText('Settings');
        await expect(preview1).toHaveAttribute('aria-label', 'Hervorgehobene Treffer');
    });
}
