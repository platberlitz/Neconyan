/* global globalThis, document, window, MutationObserver */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// Every caption these cases read is here, so a failure is never just a missing translation.
const captions = {
    'Default': 'Standard',
    'Memory': 'Gedächtnis',
    'Mewmory': 'Miaugedächtnis',
    'Settings': 'Einstellungen',
    'Connections': 'Verbindungen',
    'Presets': 'Vorlagen',
    // Miso's settings helper
    'Next': 'Weiter',
    'Show my settings': 'Meine Einstellungen zeigen',
    'On': 'Ein',
    '${0} per second': '${0} pro Sekunde',
    'scoped.miso.set_to': 'Auf ${0} stellen',
    'scoped.miso.find_it_in': 'Zu finden unter ${0}',
    'Settings → Advanced → Reply streaming': 'Einstellungen → Erweitert → Antwortanzeige',
    // The page's own windows
    'Clear cache only': 'Nur Cache leeren',
    'Clear cached thumbnails for this user? They will be rebuilt as images are loaded.': 'Vorschaubilder löschen? Sie entstehen beim Laden neu.',
    // Sidebar
    'Card & Lorebook Time Machine': 'Zeitmaschine',
    '${0} is switched off. Opens Extensions to turn it on.': '${0} ist aus. Öffnet die Erweiterungen.',
    'scoped.rail.tool_off': '${0} (aus)',
    'Expand sidebar': 'Seitenleiste ausklappen',
    'Collapse sidebar': 'Seitenleiste einklappen',
    'scoped.shell.sections': 'Bereiche von ${0}',
    // Settings search
    'scoped.count.settings_found_one': '${0} Einstellung gefunden',
    'scoped.count.settings_found_other': '${0} Einstellungen gefunden',
    // Chat bar and global search
    'Hide chat actions': 'Chat-Aktionen ausblenden',
    'Show chat actions': 'Chat-Aktionen anzeigen',
    'Search chat': 'Chat durchsuchen',
    'Hide chat search': 'Chat-Suche ausblenden',
    'Find persona': 'Persona suchen',
    'Open chat': 'Chat öffnen',
    // Settings rows
    'How it works': 'So geht das',
    'In slash command scripts (STscript), stops {{getvar::}} and {{getglobalvar::}} running macros stored inside variables.': 'Verhindert Makros aus {{getvar::}} und {{getglobalvar::}}.',
    // Labels that had a translation and did not use it
    'No ZIP selected yet.': 'Noch keine ZIP gewählt.',
    'House cats': 'Hauskatzen',
    'Spotted and wild': 'Gefleckt und wild',
    'Neconyan server console logs': 'Protokolle des Servers',
    'Provider': 'Anbieter',
    'Chat Completion Source': 'Quelle der Antworten',
    'Draft, not saved': 'Entwurf, nicht gespeichert',
    'Saved': 'Gespeichert',
    // Names a person typed, which must not turn into these
    'Lamp (off)': 'Lampe (aus)',
    '+ Lamp (off)': '+ Lampe (aus)',
};

test.beforeEach(() => test.setTimeout(240000));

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
        probe.id = 'main-tabs-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#main-tabs-probe')).toHaveText('Standard');
    return page;
}

async function openSettings(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
    await expect(page.locator('#sb-settings-tabs')).toBeVisible();
}

async function writeChat(app, avatar, name) {
    const directory = path.join(app.dataRoot, 'default-user', 'chats', path.parse(avatar).name);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, `${name}.jsonl`), [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: {} },
        { name: 'Durable Nova', is_user: false, mes: `The heliotrope lamp of ${name}.`, send_date: Date.now(), extra: {} },
    ].map(row => JSON.stringify(row)).join('\n'));
}

async function openChat(page, avatar, name) {
    await page.evaluate(async ({ avatar, name }) => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        await window.NeconyanShell.activateMode('roleplay');
        await context.openCharacterChat(name);
    }, { avatar, name });
    await expect(page.locator('#sb-bottom-chat-picker-button')).toContainText(name);
}

// Some of these buttons are hidden at this width; their labels are what is checked.
const press = locator => locator.evaluate(element => element.click());

async function search(page, query) {
    await page.evaluate(() => globalThis.NeconyanWelcome.activateRoute('search'));
    const input = page.locator('#sb-universal-search-input');
    await input.click();
    await input.fill(query);
}

test('Miso names the value and the place of a setting in German', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    await openSettings(page);
    await page.locator('#nn-settings-ask-miso').click();
    const guide = page.locator('#nn-settings-miso-guide');
    for (let step = 0; step < 3; step++) await guide.getByRole('button', { name: 'Weiter', exact: true }).click();
    await page.locator('#nn-miso-guide-device-low_memory').check();
    await guide.getByRole('button', { name: 'Meine Einstellungen zeigen', exact: true }).click();
    const targets = guide.locator('.nn-miso-guide-target');
    await expect(targets.filter({ hasText: /^Auf Ein stellen$/ })).toHaveCount(1);
    await expect(targets.filter({ hasText: /^Auf 15 pro Sekunde stellen$/ })).toHaveCount(1);
    await expect(guide.locator('.nn-miso-guide-location').filter({ hasText: 'Zu finden unter Einstellungen → Erweitert → Antwortanzeige' })).toHaveCount(1);
});

test('the thumbnail question reaches the browser window in German', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'server'));
    const button = page.locator('#sb-shell-panel-right-server').getByRole('button', { name: 'Nur Cache leeren', exact: true });
    await expect(button).toBeEnabled();
    const questions = [];
    page.once('dialog', dialog => { questions.push(dialog.message()); void dialog.dismiss(); });
    await button.click();
    expect(questions).toEqual(['Vorschaubilder löschen? Sie entstehen beim Laden neu.']);
});

test('sidebar labels are German, also after a press', async ({ app }) => {
    // The fixture switches the Time Machine off.
    const page = await openPage(await openGerman(app));
    const tool = page.locator('[data-neconyan-rail-tool="third-party/Neconyan-Time-Machine"]');
    await expect(tool).toHaveAttribute('title', 'Zeitmaschine ist aus. Öffnet die Erweiterungen.');
    await expect(tool).toHaveAttribute('aria-label', 'Zeitmaschine (aus)');

    const toggle = page.locator('#neconyan-sidebar-toggle');
    const titles = { true: 'Seitenleiste einklappen', false: 'Seitenleiste ausklappen' };
    const before = await toggle.getAttribute('aria-expanded');
    for (const expanded of [String(before !== 'true'), before]) {
        await press(toggle);
        await expect(toggle).toHaveAttribute('aria-expanded', expanded);
        await expect(toggle).toHaveAttribute('title', titles[expanded]);
        await expect(toggle).toHaveAttribute('aria-label', titles[expanded]);
    }
});

test('one and several found settings use their own form', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    await openSettings(page);
    // Search words of the test's own, so the numbers do not depend on what the settings say.
    await page.evaluate(() => {
        const drawers = [...document.querySelectorAll('#sb-settings-tabs .inline-drawer[data-settings-tab], #user-settings-block .inline-drawer[data-settings-tab]')]
            .filter(drawer => !drawer.parentElement.closest('.inline-drawer[data-settings-tab]') && drawer.dataset.sbPlatformHidden !== 'true');
        const chosen = [...new Set(drawers)].slice(0, 3);
        chosen.forEach(drawer => drawer.setAttribute('data-sb-search-aliases', 'qqdrei'));
        chosen[0].setAttribute('data-sb-search-aliases', 'qqdrei qqeins');
    });
    const input = page.locator('#settingsSearch');
    const count = page.locator('.sb-settings-search-count');
    await input.fill('qqeins');
    await expect(count).toHaveText('1 Einstellung gefunden');
    await input.fill('qqdrei');
    await expect(count).toHaveText('3 Einstellungen gefunden');
});

test('a persona "Memory" and a chat "Settings" keep their names in search and in the delete list', async ({ app }) => {
    const account = await openGerman(app, saved => {
        saved.user_avatar ||= 'user-default.png';
        saved.power_user.personas = { ...saved.power_user.personas, [saved.user_avatar]: 'Memory' };
        saved.power_user.persona_descriptions = { ...saved.power_user.persona_descriptions, [saved.user_avatar]: { description: 'Keeps the archive.' } };
    });
    await writeChat(app, account.avatar, 'Settings');
    await writeChat(app, account.avatar, 'Quiet evening');
    const page = await openPage(account);

    const results = page.locator('#sb-universal-search-results .sb-search-result');
    await search(page, 'memory');
    await expect(results.filter({ hasText: 'Persona suchen' }).locator('strong')).toHaveText('Memory');
    await expect(results.locator('strong', { hasText: /^Miaugedächtnis$/ }).first()).toBeVisible();
    await search(page, 'heliotrope settings');
    const chat = results.filter({ hasText: 'Chat öffnen' });
    await expect(chat.locator('strong')).toHaveText('Settings');

    await page.evaluate(() => globalThis.NeconyanWelcome.activateRoute('home'));
    await openChat(page, account.avatar, 'Quiet evening');
    await press(page.locator('#sb-bottom-chat-bar button:has(.fa-list-check)'));
    const names = page.locator('.sb-chat-delete-row-text strong');
    await expect(names.filter({ hasText: /^Settings$/ })).toHaveCount(1);
    await expect(names.filter({ hasText: 'Einstellungen' })).toHaveCount(0);
});

test('Quick Action lines and section labels are German after a start in German', async ({ app }) => {
    const account = await openGerman(app);
    await account.context.addInitScript(() => globalThis.localStorage.setItem('sb-desktop-quick-actions-v2', JSON.stringify([
        { type: 'tab', shellKey: 'left', tabId: 'presets', label: 'Presets', icon: 'fa-sliders' },
    ])));
    const page = await openPage(account);
    // The shell is built before the translations arrive, so only a fresh start with German chosen proves the order.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    await expect(page.locator('#sb-desktop-quick-action-list small')).toHaveText('Verbindungen · Vorlagen');
    await expect(page.locator('#left-nav-panel .sb-shell-nav')).toHaveAttribute('aria-label', 'Bereiche von Verbindungen');
    await expect(page.locator('#user-settings-block .sb-shell-nav')).toHaveAttribute('aria-label', 'Bereiche von Einstellungen');
});

test('the open chat "Settings" keeps its name in the chat list', async ({ app }) => {
    const account = await openGerman(app);
    await writeChat(app, account.avatar, 'Settings');
    const page = await openPage(account);
    // The entry under test stands in the list only while the chat bar fetches its listing, so that request is held.
    // Opening a chat asks with a file name and is answered at once.
    let heldListings = 0;
    let release;
    const released = new Promise(resolve => { release = resolve; });
    await page.route('**/api/characters/chats', async route => {
        if (!Object.hasOwn(route.request().postDataJSON(), 'file_name')) {
            heldListings++;
            await released;
        }
        await route.fallback();
    });
    try {
        await openChat(page, account.avatar, 'Settings');
        await expect.poll(() => heldListings).toBeGreaterThan(0);
        const options = page.locator('#sb-bottom-chat-select option');
        await expect(options).toHaveCount(1);
        await expect(options).toHaveText('Settings');
        // Added after the entry: once this one is German, the page localiser has been past the entry too.
        await page.evaluate(() => {
            const probe = document.createElement('span');
            probe.id = 'chat-name-probe';
            probe.textContent = 'Settings';
            document.body.append(probe);
        });
        await expect(page.locator('#chat-name-probe')).toHaveText('Einstellungen');
        await expect(options).toHaveText('Settings');
    } finally {
        release();
    }
});

test('chat bar titles are German after a press', async ({ app }) => {
    const account = await openGerman(app);
    await writeChat(app, account.avatar, 'Harbour');
    const page = await openPage(account);
    await openChat(page, account.avatar, 'Harbour');

    const actions = page.locator('.sb-bottom-chat-collapse-toggle');
    const actionTitles = { true: 'Chat-Aktionen ausblenden', false: 'Chat-Aktionen anzeigen' };
    const open = await actions.getAttribute('aria-expanded') === 'true';
    await press(actions);
    await expect(actions).toHaveAttribute('aria-expanded', String(!open));
    await expect(actions).toHaveAttribute('title', actionTitles[!open]);
    await expect(actions).toHaveAttribute('aria-label', actionTitles[!open]);

    const find = page.locator('.sb-bottom-chat-search-toggle');
    const pressed = await find.getAttribute('aria-pressed') === 'true';
    await press(find);
    await expect(find).toHaveAttribute('aria-pressed', String(!pressed));
    await expect(find).toHaveAttribute('title', pressed ? 'Chat durchsuchen' : 'Chat-Suche ausblenden');
});

test('"How it works" is still a link beside the German sentence', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    const row = page.locator('label[for="stscript_parser_flag_replace_getvar"] .nn-vt-desc');
    await expect(row).toContainText('Verhindert Makros aus {{getvar::}} und {{getglobalvar::}}.');
    await expect(row.locator('a')).toHaveText('So geht das');
    await expect(row.locator('a')).toHaveAttribute('href', /^https:\/\/.+#script-parser-options$/);
});

test('a Scenario Note "Lamp (off)" keeps its name on its switch and its chip', async ({ app }) => {
    const account = await openGerman(app, saved => {
        saved.user_avatar ||= 'user-default.png';
        saved.power_user.personas = { ...saved.power_user.personas, [saved.user_avatar]: 'Kris' };
        saved.power_user.persona_descriptions = { ...saved.power_user.persona_descriptions, [saved.user_avatar]: {
            description: 'Lights the harbour.', appendices: [{ id: 'lamp', name: 'Lamp (off)', description: 'The lamp is dark.' }],
        } };
    });
    await writeChat(app, account.avatar, 'Harbour');
    const page = await openPage(account);
    await openChat(page, account.avatar, 'Harbour');
    await page.locator('#sb-persona-bubble').click();
    const note = page.locator('.sb-persona-picker-appendix-toggle');
    await expect(note).toHaveText('Lamp (off)');
    await expect(note).toHaveAttribute('title', 'Lamp (off)');
    await note.locator('input').check();
    await expect(page.locator('.sb-persona-appendix-chip')).toHaveText('+ Lamp (off)');
});

test('the ZIP line is German until a file is chosen, and the file keeps its name', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    const line = page.locator('#sb-import-card #sb-import-zip-input + .sb-import-file-name');
    await expect(line).toHaveText('Noch keine ZIP gewählt.');
    const input = page.locator('#sb-import-card input[type="file"]');
    page.once('dialog', dialog => { void dialog.dismiss(); });
    await input.setInputFiles({ name: 'Saved.zip', mimeType: 'application/zip', buffer: Buffer.from('not imported') });
    await expect(line).toHaveText('Saved.zip');
    // Under the caption's key the name would be replaced the next time the line is translated.
    await expect(line).not.toHaveAttribute('data-i18n');
    // Dismissing the question emptied the field, so this is a change without a file.
    await input.evaluate(element => element.dispatchEvent(new Event('change')));
    await expect(line).toHaveText('Noch keine ZIP gewählt.');
});

test('the groups of cat coats have German names', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    const groups = page.locator('#sb-sleeper-coat-user-select optgroup');
    await expect(groups).toHaveCount(2);
    await expect(groups.nth(0)).toHaveAttribute('label', 'Hauskatzen');
    await expect(groups.nth(1)).toHaveAttribute('label', 'Gefleckt und wild');
});

test('the server log has a German name for screen readers', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    await expect(page.locator('.sb-console-log-output')).toHaveAttribute('aria-label', 'Protokolle des Servers');
});

test('"Provider" on Connections is German as heading and label, and is not written again and again', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
    const heading = page.locator('h4:has(+ #chat_completion_source)');
    await expect(heading).toHaveText('Anbieter');
    const writes = await page.evaluate(() => new Promise(resolve => {
        let count = 0;
        const observer = new MutationObserver(records => { count += records.length; });
        observer.observe(document.getElementById('chat_completion_source').previousElementSibling, { childList: true, characterData: true, subtree: true });
        window.setTimeout(() => { observer.disconnect(); resolve(count); }, 500);
    }));
    // Soft, so that a run shows both faults: the heading written without end, and the English label.
    expect.soft(writes).toBe(0);
    await expect(page.locator('#chat_completion_source')).toHaveAttribute('aria-label', 'Anbieter');
});

test('"Saved" is German on the character card and stays so when the line is moved', async ({ app }) => {
    const account = await openGerman(app);
    const page = await openPage(account);
    await page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar));
    }, account.avatar);
    await expect(page.locator('#form_create')).toHaveAttribute('actiontype', 'editcharacter');
    await page.locator('#description_textarea').evaluate(element => {
        element.value = 'Nova keeps the harbour lamp.';
        element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).flushCharacterSaveDebounced())).toBe(true);
    const status = page.locator('#sb_character_save_status');
    await expect(status).toHaveAttribute('data-save-status', 'saved');
    await expect(status).toHaveText('Gespeichert');
    await status.evaluate(element => element.parentElement.append(element));
    await expect(status).toHaveAttribute('data-i18n', 'Saved');
    await expect(status).toHaveText('Gespeichert');
});

test('"Saved" is German in the group editor', async ({ app }) => {
    const account = await openGerman(app);
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: 'Durable Kit', description: 'Kit is a cheerful mechanic.', first_mes: 'Hello from Kit.' } });
    expect(created.ok()).toBe(true);
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Group probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    const group = await account.post('/api/groups/create', { name: 'Two lamps', members: [account.avatar, await created.text()],
        activation_strategy: 1, roleplay: { account: stamp, operationKey: randomUUID() } });
    const page = await openPage(account);
    await page.evaluate(async id => { (await import('/scripts/group-chats.js')).select_group_chats(id, false); }, group.id);
    const status = page.locator('#sb_group_save_status');
    await expect(status).toHaveAttribute('data-save-status', 'saved');
    await expect(status).toHaveText('Gespeichert');
});
