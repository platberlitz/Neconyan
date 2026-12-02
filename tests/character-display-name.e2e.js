/* global window, document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test('Classic editor Display name and Character name ({{char}}) create, edit, search, rename, and clear', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account();
    const page = await account.open({ workspace: false });

    await page.evaluate(() => window.NeconyanShell.openTab('characters', 'characters'));
    await page.locator('#rm_button_create').click();

    await expect(page.locator('label[for="character_name_pole"]')).toHaveText('Display name');
    await expect(page.locator('label[for="character_nickname_pole"]')).toHaveText('Character name ({{char}})');
    await expect(page.locator('#character_nickname_pole')).toHaveAttribute('placeholder', 'Optional - defaults to display name');

    await page.locator('#character_name_pole').fill('Kris | The One Who Purrs');
    await page.locator('#character_nickname_pole').fill('Kris');
    await page.locator('#description_textarea').fill('{{char}} brings tea.');
    await page.locator('#sb_character_editor_tab_greetings').click();
    await page.locator('#firstmessage_textarea').fill('Purr! I am {{char}}, at your service.');
    await page.locator('#sb_character_editor_tab_char_info').click();

    const createResponse = page.waitForResponse(r => r.url().endsWith('/api/characters/create') && r.request().method() === 'POST');
    await page.locator('#create_button_label').click();
    expect((await createResponse).ok()).toBe(true);

    // Wait for character list to include the new character with Display name and nickname.
    await expect.poll(() => page.evaluate(async () => {
        const core = await import('/script.js');
        const found = core.characters.find(c => c.name === 'Kris | The One Who Purrs');
        return found ? { avatar: found.avatar, name: found.name, nickname: found.data?.nickname || '' } : null;
    })).toMatchObject({
        name: 'Kris | The One Who Purrs',
        nickname: 'Kris',
    });

    const createdAvatar = await page.evaluate(async () => {
        const core = await import('/script.js');
        return core.characters.find(c => c.name === 'Kris | The One Who Purrs')?.avatar || '';
    });
    expect(createdAvatar).toBeTruthy();

    // Character list displays Display name and matches search by both Character name and Display name.
    await page.evaluate(async () => {
        const core = await import('/script.js');
        await core.printCharacters();
        window.NeconyanShell.openTab('characters', 'characters');
    });

    const searchInput = page.locator('#character_search_bar');
    await searchInput.fill('Kris');
    await expect(page.locator('#rm_print_characters_block .character_select .ch_name', { hasText: 'Kris | The One Who Purrs' })).toBeVisible();

    await searchInput.fill('One Who Purrs');
    await expect(page.locator('#rm_print_characters_block .character_select .ch_name', { hasText: 'Kris | The One Who Purrs' })).toBeVisible();

    await searchInput.fill('');

    // Open chat with the character and verify {{char}} and chat bubble use Character name ("Kris").
    await page.evaluate(async (avatar) => {
        const core = await import('/script.js');
        const index = core.characters.findIndex(c => c.avatar === avatar);
        await core.selectCharacterById(index);
    }, createdAvatar);

    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().name2)).toBe('Kris');

    const firstMes = page.locator('#chat .mes[mesid="0"]');
    await expect(firstMes.locator('.name_text')).toHaveText('Kris');
    await expect(firstMes.locator('.mes_text')).toContainText('Purr! I am Kris, at your service.');

    // Verify shallow reload preserves nickname immediately.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
    await expect.poll(() => page.evaluate(async (avatar) => {
        const core = await import('/script.js');
        const found = core.characters.find(c => c.avatar === avatar);
        return found ? { name: found.name, nickname: found.data?.nickname || '' } : null;
    }, createdAvatar)).toEqual({
        name: 'Kris | The One Who Purrs',
        nickname: 'Kris',
    });

    // Open chat again, then edit Character name in Classic Editor and verify live name2 update without reload.
    await page.evaluate(async (avatar) => {
        const core = await import('/script.js');
        const index = core.characters.findIndex(c => c.avatar === avatar);
        await core.selectCharacterById(index);
        await core.printCharacters();
        window.NeconyanShell.openTab('characters', 'characters');
    }, createdAvatar);
    await page.locator('#rm_print_characters_block .character_select', { hasText: 'Kris | The One Who Purrs' })
        .locator('[data-entity-action="edit-card"]').click();

    await expect(page.locator('#character_name_pole')).toHaveValue('Kris | The One Who Purrs');
    await expect(page.locator('#character_nickname_pole')).toHaveValue('Kris');
    // Imported chats speak under the Character name the chat shows.
    await expect(page.locator('#chat_import_character_name')).toHaveValue('Kris');

    const editNickResponse = page.waitForResponse(r => r.url().endsWith('/api/characters/edit') && r.request().method() === 'POST');
    await page.locator('#character_nickname_pole').fill('Kit');
    await page.getByRole('button', { name: 'Save now', exact: true }).click();
    expect((await editNickResponse).ok()).toBe(true);

    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().name2)).toBe('Kit');

    // Verify search finds the character by a Character name that is not a substring of Display name.
    await page.locator('#rm_button_back').click();
    await searchInput.fill('Kit');
    await expect(page.locator('#rm_print_characters_block .character_select .ch_name', { hasText: 'Kris | The One Who Purrs' })).toBeVisible();
    await searchInput.fill('');

    // Re-open editor on the active character and verify Display name rename preserves data.nickname without clobbering chat bubbles.
    await page.locator('#rm_print_characters_block .character_select', { hasText: 'Kris | The One Who Purrs' })
        .locator('[data-entity-action="edit-card"]').click();
    await page.evaluate(async () => {
        const core = await import('/script.js');
        await core.renameCharacter('Kris | Royal Butler');
    });

    await expect.poll(() => page.evaluate(async () => {
        const core = await import('/script.js');
        const current = core.characters[core.this_chid];
        return current ? {
            name: current.name,
            nickname: current.data?.nickname || '',
            name2: window.SillyTavern.getContext().name2,
            firstMesName: core.chat?.[0]?.name || '',
        } : null;
    })).toEqual({
        name: 'Kris | Royal Butler',
        nickname: 'Kit',
        name2: 'Kit',
        firstMesName: 'Kit',
    });

    // Clear Character name -> falls back to Display name immediately and omits data.nickname on disk.
    const clearNickResponse = page.waitForResponse(r => r.url().endsWith('/api/characters/edit') && r.request().method() === 'POST');
    await page.locator('#character_nickname_pole').fill('');
    await page.getByRole('button', { name: 'Save now', exact: true }).click();
    expect((await clearNickResponse).ok()).toBe(true);

    await expect.poll(() => page.evaluate(async () => {
        const core = await import('/script.js');
        const current = core.characters[core.this_chid];
        return current ? {
            name: current.name,
            nickname: current.data?.nickname ?? null,
            name2: window.SillyTavern.getContext().name2,
        } : null;
    })).toEqual({
        name: 'Kris | Royal Butler',
        nickname: null,
        name2: 'Kris | Royal Butler',
    });
});

for (const phone of [false, true]) {
    test(`Catelier and Classic Editor Display name + Character name layout and publish on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone });
        const page = await account.open({ workspace: false });

        await page.evaluate(() => window.NeconyanShell.openTab('characters', 'characters'));
        await page.locator('#rm_button_create').click();

        // Check Classic Editor geometry: no clipping or horizontal overflow, comfortable tap target height.
        const classicLayout = await page.evaluate(() => {
            const panel = document.querySelector('#right-nav-panel');
            const nameInput = document.querySelector('#character_name_pole');
            const nickInput = document.querySelector('#character_nickname_pole');
            if (!panel || !nameInput || !nickInput) return null;
            const p = panel.getBoundingClientRect();
            const n = nameInput.getBoundingClientRect();
            const k = nickInput.getBoundingClientRect();
            const labelGap = (input, rect) => rect.top - document.querySelector(`label[for="${input.id}"]`).getBoundingClientRect().bottom;
            return {
                overflowX: panel.scrollWidth - panel.clientWidth,
                nickTopAfterName: k.top >= n.bottom - 1,
                nickHeight: k.height,
                nickWithinPanel: k.left >= p.left - 1 && k.right <= p.right + 1,
                nickWidth: k.width,
                nameLabelGap: labelGap(nameInput, n),
                nickLabelGap: labelGap(nickInput, k),
            };
        });
        expect(classicLayout).not.toBeNull();
        // Both name fields sit 4px under their labels.
        expect(classicLayout.nameLabelGap).toBeCloseTo(4, 0);
        expect(classicLayout.nickLabelGap).toBeCloseTo(4, 0);
        expect(classicLayout.overflowX).toBeLessThanOrEqual(2);
        expect(classicLayout.nickTopAfterName).toBe(true);
        expect(classicLayout.nickHeight).toBeGreaterThanOrEqual(36);
        expect(classicLayout.nickWithinPanel).toBe(true);
        expect(classicLayout.nickWidth).toBeGreaterThanOrEqual(180);

        // Switch to Catelier and publish a card with both Display name and Character name.
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await creator.getByLabel('Display name', { exact: true }).fill('Mochi | Midnight Baker');
        await creator.getByLabel('Character name ({{char}})', { exact: true }).fill('Mochi');
        await creator.getByLabel('Description', { exact: true }).fill('{{char}} bakes warm brioche.');

        await creator.getByRole('button', { name: 'Review & save', exact: true }).click();
        await creator.getByRole('button', { name: 'Save to library', exact: true }).click();

        await expect.poll(() => page.evaluate(async () => {
            const core = await import('/script.js');
            const found = core.characters.find(c => c.name === 'Mochi | Midnight Baker');
            return found ? { name: found.name, nickname: found.data?.nickname || '' } : null;
        }), { timeout: 20000 }).toEqual({
            name: 'Mochi | Midnight Baker',
            nickname: 'Mochi',
        });
    });
}
