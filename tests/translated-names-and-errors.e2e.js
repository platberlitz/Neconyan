/* global globalThis, document, window */
import fs from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// "Default" is a caption of the app ("Standard" in German), so a tag, folder or lorebook called Default shows when a name is translated by mistake.
const captions = {
    'Untitled entry': 'Eintrag ohne Titel',
    'Could not save the lorebook': 'Lorebook nicht gespeichert',
    'This lorebook has changed since you opened it. Nothing was overwritten; copy your draft, then reload before saving again.': 'Dieses Lorebook wurde inzwischen woanders geändert. Nichts wurde überschrieben.',
    'Lorebook save failed with status ${0}': 'Das Speichern ist fehlgeschlagen (Status ${0}).',
    'JannyAI import rate limited': 'Zu viele JannyAI-Importe',
    'Too many JannyAI imports in a short time. Try again ${0}.': 'Zu viele Importe in kurzer Zeit. Versuche es ${0} erneut.',
    'scoped.count.janny_retry_one': 'in ${0} Sekunde',
    'scoped.count.janny_retry_other': 'in ${0} Sekunden',
    'JannyAI login needed on the server': 'JannyAI-Anmeldung auf dem Server nötig',
    'The Neconyan server\'s JannyAI browser is logged out or stuck at a Cloudflare check. ${0} ${1}': 'Der JannyAI-Browser des Servers ist abgemeldet. ${0} ${1}',
    'Logging in or passing the check in your own browser does not count: the import runs in a separate browser on the Neconyan server.': 'Deine eigene Anmeldung zählt nicht für den Server.',
};

const entry = (uid, comment) => ({
    uid, key: ['harbour'], keysecondary: [], comment, content: 'The harbour crew.', constant: false, selective: true, order: 100 - uid, position: 0, disable: false,
});

async function openGerman(app, configureSettings) {
    const account = await app.account({ seedConversation: false, configureSettings });
    await account.context.addInitScript(() => globalThis.localStorage.setItem('language', 'de-de'));
    await account.context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...captions } });
    });
    return account;
}

async function openPage(account) {
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    // Proof that the page localiser is at work: an unmarked "Default" does become "Standard".
    await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.id = 'translated-names-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#translated-names-probe')).toHaveText('Standard');
    return page;
}

async function openEntry(page, book, uid) {
    await page.evaluate(() => window.NeconyanShell.openTab('characters', 'world-info'));
    await expect(page.locator('#world_editor_select option', { hasText: 'Harbour book' })).toBeAttached();
    await page.evaluate(name => {
        const option = [...document.querySelectorAll('#world_editor_select option')].find(candidate => candidate.value !== '' && candidate.textContent === name);
        globalThis.$('#world_editor_select').val(option.value).trigger('change');
    }, book);
    const row = page.locator(`#world_popup_entries_list .world_entry[uid="${uid}"]`);
    await row.locator('.inline-drawer-toggle').first().click();
    return row;
}

test('tags, folders, lorebooks, entries and expressions called Default keep their name', async ({ app }) => {
    test.setTimeout(240000);
    const account = await openGerman(app, saved => {
        const tag = { folder_type: 'NONE', filter_state: 'UNDEFINED', is_hidden_on_character_card: false, color: '', color2: '', create_date: 1700000000000 };
        saved.tags = [{ ...tag, id: 'typed-tag', name: 'Default', sort_order: 1 }, { ...tag, id: 'typed-folder', name: 'Settings', folder_type: 'OPEN', sort_order: 2 }];
        saved.tag_map = {};
        saved.extension_settings.disabledExtensions = saved.extension_settings.disabledExtensions.filter(id => id !== 'expressions');
        saved.extension_settings.expressions = { ...saved.extension_settings.expressions, custom: ['Default'] };
    });
    await account.post('/api/worldinfo/edit', { name: 'Default', data: { entries: { 0: entry(0, 'Default') } } });
    await account.post('/api/worldinfo/edit', { name: 'Harbour book', data: { entries: { 0: entry(0, 'Default') } } });
    const page = await openPage(account);

    await test.step('the two tag lists of the tag manager', async () => {
        await page.evaluate(() => window.NeconyanShell.openTab('characters', 'characters'));
        await page.evaluate(() => document.querySelector('.tags_view').click());
        await page.locator('#tag_view_list:visible').waitFor();
        await page.locator('#neconyan_tag_manager_tab_entities').click();
        const chip = page.locator('.neconyan-tag-assign-chip[data-tag-id="typed-tag"]');
        await expect.soft(chip).toHaveText('Default');
        const add = page.locator('.neconyan-tag-entity-row .neconyan-tag-entity-add').first();
        await add.focus();
        await expect.soft(add.locator('option[value="typed-tag"]')).toHaveText('Default');
        await expect.soft(add.locator('option[value="typed-folder"]')).toHaveText('Settings');
        await page.locator('dialog[open]').last().locator('.popup-button-ok').click();
    });

    await test.step('the folder picker under "Sort imports by site"', async () => {
        await page.evaluate(() => { void import('/scripts/neconyan-character-folders.js').then(module => module.openOrganiser()); });
        const option = page.locator('.neconyan-folder-organiser-sites select').first().locator('option[value="typed-folder"]');
        await expect.soft(option).toHaveText('Settings');
        await page.locator('dialog[open]').filter({ has: page.locator('.neconyan-folder-organiser') }).locator('.popup-button-ok').click();
    });

    await test.step('the fallback expression picker', async () => {
        await expect(page.locator('#expression_fallback option[value="Default"]')).toBeAttached();
        await expect.soft(page.locator('#expression_fallback option[value="Default"]')).toHaveText('Default');
        await expect.soft(page.locator('#expression_custom option[value="Default"]')).toHaveText('Default');
    });

    await test.step('the entry heading and the window that moves an entry', async () => {
        const row = await openEntry(page, 'Harbour book', 0);
        await row.locator('.move_entry_button').click();
        const target = page.locator('#move_entry_target_select');
        await expect(target).toBeVisible();
        await expect.soft(target.locator('option', { hasText: /^(Default|Standard)$/ })).toHaveText('Default');
        // Last, so the page localiser has had its turn with the heading.
        await expect.soft(page.locator('#world_popup_editor_title')).toHaveText('Default');
    });
});

test('a lorebook that cannot be saved says why in the chosen language', async ({ app }) => {
    test.setTimeout(240000);
    const account = await openGerman(app);
    await account.post('/api/worldinfo/edit', { name: 'Harbour book', data: { entries: { 0: entry(0, 'Crew') } } });
    const page = await openPage(account);
    await openEntry(page, 'Harbour book', 0);
    const content = page.locator('#world_popup_editor_host textarea[name="content"]');
    await expect(content).toHaveValue('The harbour crew.');
    const notice = page.locator('.toast-error').filter({ hasText: 'Lorebook nicht gespeichert' }).locator('.toast-message');

    await page.route('**/api/worldinfo/edit', route => route.fulfill({ status: 500, json: {} }));
    await content.fill('The harbour crew and their cat.');
    await expect.soft(notice.last()).toHaveText('Das Speichern ist fehlgeschlagen (Status 500).', { timeout: 15000 });
    await page.unroute('**/api/worldinfo/edit');
    await page.evaluate(() => globalThis.toastr.remove());

    // Someone saves another version of the same lorebook; the next save here is refused by the server itself.
    await account.post('/api/worldinfo/edit', { name: 'Harbour book', data: { entries: { 0: { ...entry(0, 'Crew'), content: 'Changed elsewhere.' } } } });
    const refused = page.waitForResponse(response => response.url().endsWith('/api/worldinfo/edit'));
    await content.fill('The harbour crew, their cat and a dog.');
    expect((await refused).status()).toBe(409);
    await expect(notice.last()).toHaveText('Dieses Lorebook wurde inzwischen woanders geändert. Nichts wurde überschrieben.');
});

/** What a language ships for a key: its own supplement counts before the base dictionary. */
async function shipped(language, key) {
    const [own, base] = await Promise.all([`neconyan/${language}`, language].map(async name =>
        JSON.parse(await fs.readFile(new URL(`../public/locales/${name}.json`, import.meta.url), 'utf8'))));
    return own[key] ?? base[key];
}

// The shipped dictionaries, no captions of this file: a heading with a translation of its own used to wipe out the name in it.
for (const language of ['de-de', 'ja-jp']) test(`the window of the chat lorebook shows the name of the chat (${language})`, async ({ app }) => {
    test.setTimeout(240000);
    const account = await app.account({ seedConversation: false });
    await account.context.addInitScript(value => globalThis.localStorage.setItem('language', value), language);
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const chat = await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        void import('/scripts/world-info.js').then(module => module.assignLorebookToChat({}));
        return core.getCurrentChatId();
    }, account.avatar);
    expect(chat).toBeTruthy();
    const heading = page.locator('dialog.popup[open] .chat_world h4');
    await expect(heading.locator('.chat_name')).toBeVisible();
    await expect(heading.locator('.chat_name')).toHaveText(chat);
    await expect(heading).toHaveText(`${await shipped(language, 'Chat Lorebook for')} ${chat}`);
    await expect(page.locator('dialog.popup[open] [data-i18n="chat_world_template_txt"]')).toHaveText(await shipped(language, 'chat_world_template_txt'));
});

test('the JannyAI import answers in whole sentences of the chosen language', async ({ app }) => {
    test.setTimeout(240000);
    const account = await openGerman(app);
    const page = await openPage(account);
    let answer;
    await page.route('**/api/content/importURL', route => route.fulfill({ status: 404, body: 'Not Found' }));
    await page.route('**/api/plugins/neconyan-botsearcher/url-card', route => route.fulfill({ status: 503, json: answer }));
    const ask = async value => {
        answer = value;
        await page.evaluate(() => globalThis.toastr.remove());
        await page.evaluate(async () => (await import('/scripts/utils.js'))
            .importFromExternalUrl('https://jannyai.com/characters/11111111-2222-4333-8444-555555555555_character-test'));
        return page.locator('.toast-warning');
    };

    for (const [seconds, words] of [[1, 'in 1 Sekunde'], [5, 'in 5 Sekunden']]) {
        const toast = await ask({ error: 'rate_limited', retryAfter: seconds });
        await expect.soft(toast.locator('.toast-title')).toHaveText('Zu viele JannyAI-Importe');
        await expect.soft(toast.locator('.toast-message')).toHaveText(`Zu viele Importe in kurzer Zeit. Versuche es ${words} erneut.`);
    }
    const login = await ask({ error: 'janny_login_required' });
    await expect.soft(login.locator('.toast-title')).toHaveText('JannyAI-Anmeldung auf dem Server nötig');
    await expect.soft(login.locator('.toast-message')).toContainText('Der JannyAI-Browser des Servers ist abgemeldet. Deine eigene Anmeldung zählt nicht für den Server.');
});

test('a lorebook and an entry called Default keep their names in the lorebook tools', async ({ app }) => {
    test.setTimeout(240000);
    const account = await openGerman(app);
    await account.post('/api/worldinfo/edit', { name: 'Default', data: { entries: { 0: { ...entry(0, 'Default'), constant: true } } } });
    const page = await openPage(account);
    await page.evaluate(() => window.NeconyanShell.openTab('characters', 'world-info'));
    await expect(page.locator('#world_editor_select option', { hasText: /^(Default|Standard)$/ })).toBeAttached();
    await page.evaluate(() => {
        const option = [...document.querySelectorAll('#world_editor_select option')].find(candidate => candidate.value !== '' && /^(Default|Standard)$/.test(candidate.textContent));
        globalThis.$('#world_editor_select').val(option.value).trigger('change');
    });
    await expect(page.locator('#world_popup_entries_list .world_entry[uid="0"]')).toBeAttached();
    // The book is named in the selector; the lorebook has to be called Default, not Standard.
    await expect.soft(page.locator('#world_editor_select option:checked')).toHaveText('Default');
    await page.locator('#neco-lore-token-meter').click();
    // The button of an always active entry is the entry's title and nothing else.
    const jump = page.locator('.neco-lore-token-list li button');
    await expect(jump).toHaveCount(1);
    await expect.soft(jump).toHaveText('Default');
});

test('health findings and version history keep user-typed names called Default', async ({ app }) => {
    test.setTimeout(240000);
    const account = await openGerman(app);
    await account.post('/api/worldinfo/edit', {
        name: 'Harbour book',
        data: {
            entries: {
                0: { ...entry(0, 'Default'), key: [], selective: false, constant: false },
                1: { ...entry(1, 'Default'), key: ['Default'], selective: false, constant: false },
                2: { ...entry(2, 'Settings'), key: ['Default'], selective: false, constant: false },
            },
        },
    });
    const page = await openPage(account);
    await page.evaluate(() => window.NeconyanShell.openTab('characters', 'world-info'));
    await expect(page.locator('#world_editor_select option', { hasText: 'Harbour book' })).toBeAttached();
    await page.evaluate(() => {
        const option = [...document.querySelectorAll('#world_editor_select option')].find(candidate => candidate.value !== '' && candidate.textContent === 'Harbour book');
        globalThis.$('#world_editor_select').val(option.value).trigger('change');
    });
    await expect(page.locator('#world_popup_entries_list .world_entry[uid="0"]')).toBeAttached();

    const historyButton = page.locator('#neco-lore-history-button');
    await expect(historyButton).toBeEnabled();
    await historyButton.click();
    await page.locator('#neco-lore-commit-message').fill('Default');
    await page.locator('#neco-lore-history [data-commit]').click();
    const commitMessage = page.locator('.neco-lore-history-list button strong');
    await expect(commitMessage).toHaveCount(1);
    await page.evaluate(probeId => {
        const probe = document.createElement('span');
        probe.id = probeId;
        probe.textContent = 'Default';
        document.body.append(probe);
    }, 'translated-names-history-probe');
    await expect(page.locator('#translated-names-history-probe')).toHaveText('Standard');
    await expect.soft(commitMessage).toHaveText('Default');

    await page.locator('#neco-lore-tab-health').click();
    const rows = page.locator('.neco-lore-health-results li');
    await expect(rows).toHaveCount(2);
    await page.evaluate(probeId => {
        const probe = document.createElement('span');
        probe.id = probeId;
        probe.textContent = 'Default';
        document.body.append(probe);
    }, 'translated-names-health-probe');
    await expect(page.locator('#translated-names-health-probe')).toHaveText('Standard');

    const neverActivatable = rows.nth(0);
    await expect.soft(neverActivatable.locator('p')).toHaveText('Eintrag „Default“ hat weder primäre Schlüssel noch eine alternative Aktivierungsquelle – er kann nie aktiviert werden.');

    const duplicateKey = rows.nth(1);
    await expect.soft(duplicateKey.locator('p')).toHaveText('Einträge "Default" and "Settings" teilen sich den primären Schlüssel „Default“ – sie konkurrieren um dieselbe Aktivierung.');
    await expect.soft(duplicateKey.locator('code')).toHaveText('Default');
    await expect.soft(duplicateKey.locator('.neco-lore-actions button').nth(0)).toHaveText('Zu Default springen');
    await expect.soft(duplicateKey.locator('.neco-lore-actions button').nth(1)).toHaveText('Zu Settings springen');
});
