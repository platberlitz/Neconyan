/* global globalThis, document, window, Storage */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { normalizeSession, normalizeSettings } from '../public/scripts/extensions/third-party/Neconyan-Hopper/src/core.js';
import { PLUGIN_ID, PROTOCOL_VERSION } from '../public/scripts/extensions/third-party/Neconyan-BotSearcher/shared/schema.js';
import { QUICK_REPLY_TEMPLATES } from '../public/scripts/extensions/quick-reply/src/quick-reply-templates.js';

// "Default", "Continue", "Settings" and "Male" are captions of the app, so a thing with such a name shows when a name is translated by mistake.
// Every caption these cases read is here, so a failure is never just a missing translation.
const captions = {
    'Default': 'Standard',
    'Continue': 'Weiter',
    'Settings': 'Einstellungen',
    'Male': 'Männlich',
    // Quick Reply and Regex
    'Are you sure you want to delete the Quick Reply Set "${0}"?': 'Soll das Set „${0}“ gelöscht werden?',
    'A Quick Reply Set named "${0}" already exists.': 'Das Set „${0}“ gibt es schon.',
    'Are you sure you want to delete this regex preset?': 'Soll diese Regex-Vorlage gelöscht werden?',
    'Keep writing the last reply from where it stopped': 'Schreibt die letzte Antwort weiter',
    'Open context menu': 'Kontextmenü öffnen',
    'Ready-made buttons': 'Fertige Buttons',
    'Add the ${0} set': 'Set ${0} hinzufügen',
    'Buttons in ${0}': 'Buttons in ${0}',
    'scoped.quick_reply.set_story_controls': 'Story-Steuerung',
    'Try again': 'Nochmal',
    'Write for me': 'Für mich schreiben',
    'Write a new version of the last reply': 'Schreibt die letzte Antwort neu',
    'Let the AI draft your next message in the box, so you can check it before sending': 'Die KI entwirft deine nächste Nachricht im Feld, zum Prüfen vor dem Senden',
    // Text to Speech
    'scoped.tts.default_voice': '[Standardstimme]',
    'The voice chosen for ${0} could not be found. Check the text to speech settings.': 'Die Stimme für ${0} fehlt.',
    'TTS provider ${0} did not load.': 'Der Sprachdienst ${0} wurde nicht geladen.',
    // Dialogue Colours
    '${0} is already in the list.': '${0} steht schon in der Liste.',
    'Delete ${0}?': '${0} löschen?',
    'Character removed.': 'Figur entfernt.',
    // Prompt Tags
    'This chat': 'Dieser Chat',
    'Active source: “${0}”.': 'Aktive Quelle: „${0}“.',
    'Assigned “${0}”, shadowed by ${1}.': '„${0}“ zugewiesen, verdeckt von: ${1}.',
    // BotSearcher
    'Untitled': 'Ohne Titel',
    'Review': 'Prüfen',
    'Review ${0}': '${0} prüfen',
    'Shortlist': 'Merkliste',
    'Shortlist ${0}': '${0} vormerken',
    'Filter by tag ${0}': 'Nach Tag ${0} filtern',
    'Bookmark': 'Lesezeichen setzen',
    'Remove bookmark': 'Lesezeichen entfernen',
    'scoped.botsearcher.imported': 'Importiert: ${0}',
    'Already in your collection: ${0}': 'Schon in deiner Sammlung: ${0}',
    // Meower
    'New posts: ${0} (${1})': 'Neue Beiträge: ${0} (${1})',
    'New profile: ${0} @${1}': 'Neues Profil: ${0} @${1}',
    // The plain word is one saved set of settings. German has "Profile" for several, which is the English key for one.
    'Profile': 'Profil',
    'Profiles': 'Profile',
    'scoped.hopper.cast_profiles': 'Profile',
    'scoped.hopper.profile': 'Profil',
    'scoped.hopper.new_profile': 'Neues Profil',
    'Your draft could not be saved on this device. Keep this tab open. ${0}': 'Dein Entwurf wurde hier nicht gespeichert. Lass den Tab offen. ${0}',
    'Could not save or read Meower storage (${0}).': 'Der Meower-Speicher antwortet nicht (${0}).',
};

const coloursPath = '/scripts/extensions/third-party/sillytavern-character-colors/src';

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
        probe.id = 'extension-names-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#extension-names-probe')).toHaveText('Standard');
    return page;
}

// The settings of most extensions sit in closed drawers, so their buttons are pressed directly.
const press = (page, selector) => page.evaluate(target => document.querySelector(target).click(), selector);
const choose = (page, selector, value) => page.evaluate(({ target, chosen }) => {
    const select = document.querySelector(target);
    select.value = chosen;
    select.dispatchEvent(new Event('change'));
}, { target: selector, chosen: value });
const openQuestion = page => page.locator('dialog.popup[open] .popup-content');
const answer = async (page, button) => {
    await page.locator(`dialog.popup[open] ${button}`).click();
    await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
};

async function openCharacter(page, account) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
}

// ---- Quick Reply and Regex ----

async function saveQuickReplySet(account, set) {
    const response = await account.context.request.post('/api/quick-replies/save', { headers: account.headers, data: { version: 2, ...set } });
    expect(response.ok()).toBe(true);
}

test('the question before deleting a quick reply set called Default says Default', async ({ app }) => {
    const account = await openGerman(app);
    await saveQuickReplySet(account, { name: 'Default', qrList: [] });
    const page = await openPage(account);
    await expect(page.locator('#qr--set option[value="Default"]')).toBeAttached();
    await choose(page, '#qr--set', 'Default');
    await press(page, '#qr--set-delete');
    await expect(openQuestion(page)).toBeVisible();
    await expect(openQuestion(page)).toContainText('Soll das Set „Default“ gelöscht werden?');
});

test('a quick reply set named with picture code shows that name as plain text and runs nothing', async ({ app }) => {
    const name = '<img src="x" onerror="window.qrSetNameRan = true">';
    const account = await openGerman(app);
    const page = await openPage(account);
    const importSet = () => page.locator('#qr--set-importFile').setInputFiles({
        name: 'set.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 2, name, qrList: [] })),
    });
    const question = openQuestion(page);

    await importSet();
    await expect(page.locator('#qr--set')).toHaveValue(name);

    // The app saves, then builds its settings anew and selects the set again; mark the present menu to tell the new one.
    await page.evaluate(() => { document.querySelector('#qr--set').dataset.beforeReplace = ''; });
    await importSet();
    await expect(question).toBeVisible();
    await expect.soft(question).toContainText(`Das Set „${name}“ gibt es schon.`);
    await expect.soft(question.locator('img')).toHaveCount(0);
    const replaced = page.waitForResponse(response => response.url().endsWith('/api/quick-replies/save'));
    await answer(page, '.popup-button-ok');
    await replaced;
    await expect(page.locator('#qr--set[data-before-replace]')).toHaveCount(0);
    await expect(page.locator('#qr--set')).toHaveValue(name);

    await press(page, '#qr--set-delete');
    await expect(question).toBeVisible();
    await expect.soft(question).toContainText(`Soll das Set „${name}“ gelöscht werden?`);
    await expect.soft(question.locator('img')).toHaveCount(0);
    await answer(page, '.popup-button-ok');
    await expect.poll(() => page.evaluate(set => Boolean(globalThis.quickReplyApi.getSetByName(set)), name)).toBe(false);
    expect(await page.evaluate(() => window.qrSetNameRan)).toBeUndefined();
});

test('a quick reply tooltip you typed stays, and the ready-made ones and the menu arrow are translated', async ({ app }) => {
    const account = await openGerman(app, saved => {
        saved.extension_settings.quickReplyV2 = { isEnabled: true, config: { setList: [{ set: 'Harbour set', isVisible: true }] } };
    });
    await saveQuickReplySet(account, { name: 'Harbour set', qrList: [
        { id: 1, label: 'Typed', title: 'Settings', message: '/echo hello', contextList: [{ set: 'Harbour set', isChained: false }] },
        { id: 2, label: 'Ready-made', title: 'Keep writing the last reply from where it stopped', message: '/continue' },
    ] });
    const page = await openPage(account);
    const button = label => page.locator('#qr--bar .qr--button', { has: page.locator('.qr--button-label', { hasText: label }) });
    // The ready-made tooltip first: once it is German, the page localiser has had its turn with the bar.
    await expect(button('Ready-made')).toHaveAttribute('title', 'Schreibt die letzte Antwort weiter');
    await expect.soft(button('Typed')).toHaveAttribute('title', 'Settings');
    await expect.soft(button('Typed').locator('.qr--button-expander')).toHaveAttribute('title', 'Kontextmenü öffnen');
});

test('a ready-made quick reply set is added in German and still sends the English messages', async ({ app }) => {
    const account = await openGerman(app);
    const page = await openPage(account);
    const template = QUICK_REPLY_TEMPLATES.find(item => item.id === 'story-controls');
    const german = [
        { label: 'Weiter', title: 'Schreibt die letzte Antwort weiter' },
        { label: 'Nochmal', title: 'Schreibt die letzte Antwort neu' },
        { label: 'Für mich schreiben', title: 'Die KI entwirft deine nächste Nachricht im Feld, zum Prüfen vor dem Senden' },
    ];
    await press(page, '#qr--browseTemplates');
    const picker = page.locator('dialog.popup[open] .qr--templates');
    await expect(picker.locator('.qr--templates-title')).toHaveText('Fertige Buttons');
    const card = picker.locator('.qr--template[data-template="story-controls"]');
    await expect.soft(card.locator('.qr--template-name')).toHaveText('Story-Steuerung');
    // The spoken labels carry the German name too.
    await expect.soft(card.locator('.qr--template-add')).toHaveAttribute('aria-label', 'Set Story-Steuerung hinzufügen');
    await expect.soft(card.locator('.qr--template-replies')).toHaveAttribute('aria-label', 'Buttons in Story-Steuerung');
    await expect.soft(card.locator('.qr--template-reply > span:first-of-type')).toHaveText(german.map(reply => reply.label));
    await expect.soft(card.locator('.qr--template-reply')).toHaveCount(template.replies.length);

    const saved = page.waitForResponse(response => response.url().endsWith('/api/quick-replies/save'));
    await card.locator('.qr--template-add').click();
    await saved;
    await expect(card).toHaveClass(/qr--isAdded/);

    const stored = await page.evaluate(() => globalThis.quickReplyApi.getSetByName('Story-Steuerung')?.qrList.map(({ label, title, message }) => ({ label, title, message })));
    expect(stored).toEqual(template.replies.map((reply, index) => ({ ...german[index], message: reply.message })));
    expect(await page.evaluate(() => Boolean(globalThis.quickReplyApi.getSetByName('Story controls')))).toBe(false);
});

test('the question before deleting a regex preset called Default says Default', async ({ app }) => {
    const account = await openGerman(app, saved => {
        saved.extension_settings.regex_presets = [{ id: 'named', name: 'Default', isSelected: true, global: [], scoped: [], preset: [] }];
    });
    const page = await openPage(account);
    await expect(page.locator('#regex_presets')).toHaveValue('named');
    await press(page, '#regex_preset_delete');
    const question = openQuestion(page);
    await expect(question).toContainText('Soll diese Regex-Vorlage gelöscht werden?');
    await expect(question).toContainText('Default');
    await expect(question).not.toContainText('Standard');
});

// ---- Text to Speech ----

/** Lets a character called Default speak with a voice that the speech service lists without an id. */
async function speakAsDefault(app) {
    const account = await openGerman(app, saved => {
        saved.extension_settings.tts = {
            enabled: true, auto_generation: false, currentProvider: 'Silero', playback_rate: 1,
            Silero: { provider_endpoint: '/tts-fixture', voiceMap: { 'Default': 'Nameless', '[Default Voice]': 'Male' } },
        };
    });
    await account.context.route('**/tts-fixture/**', route => route.request().url().endsWith('/speakers')
        ? route.fulfill({ json: [{ name: 'Male', voice_id: 'male' }, { name: 'Nameless', voice_id: null }] })
        : route.fulfill({ json: {} }));
    const page = await openPage(account);
    await page.evaluate(async () => {
        const tts = await import('/scripts/extensions/tts/index.js');
        await tts.init();
        await tts.narrateTtsMessage({ name: 'Default', mes: 'Hello.' }, { manual: true, force: true, unrestrictedVoiceMap: true });
    });
    return page;
}

test('the voice list keeps the names of characters and voices and translates the default voice', async ({ app }) => {
    const page = await speakAsDefault(app);
    const voice = page.locator('#tts_voicemap_char_Default_voice');
    // The app's own row and menu entry.
    await expect.soft(page.locator('#tts_voicemap_block > div').first().locator('span')).toHaveText('[Standardstimme]');
    await expect.soft(voice.locator('option[value="[Default Voice]"]')).toHaveText('[Standardstimme]');
    // Names.
    await expect.soft(page.locator('#tts_voicemap_char_Default')).toHaveText('Default');
    await expect.soft(voice.locator('option[value="Male"]')).toHaveText('Male');
    const stored = await page.evaluate(async () => (await import('/scripts/extensions.js')).extension_settings.tts.Silero.voiceMap);
    expect(stored).toMatchObject({ 'Default': 'Nameless', '[Default Voice]': 'Male' });
});

test('a missing voice is reported in German with the name of the character as written', async ({ app }) => {
    const page = await speakAsDefault(app);
    await expect(page.locator('.toast-error .toast-message', { hasText: 'Die Stimme für' }).first()).toHaveText('Die Stimme für Default fehlt.');
});

test('a speech service that does not load is reported in German without "Error:"', async ({ app }) => {
    const account = await openGerman(app);
    await account.context.route(/\/scripts\/extensions\/tts\/vits(?:-[a-f0-9]+)?\.js(?:\?|$)/, route => route.fulfill({
        contentType: 'text/javascript', body: 'export const VITSTtsProvider = undefined;',
    }));
    const page = await openPage(account);
    await page.waitForFunction(() => globalThis._ttsExtensionInitialized && document.querySelector('#tts_provider option[value="VITS"]'));
    await page.evaluate(() => globalThis.$('#tts_provider').val('VITS').trigger('change'));
    await expect(page.locator('.toast-error .toast-message', { hasText: 'VITS' }).first()).toHaveText('Der Sprachdienst VITS wurde nicht geladen.');
});

// ---- Dialogue Colours ----

async function openWithColouredDefault(app) {
    const account = await openGerman(app);
    const page = await openPage(account);
    await openCharacter(page, account);
    await page.evaluate(async path => {
        const { runtimeState } = await import(`${path}/state.js`);
        if (!runtimeState.ready) throw new Error('Dialogue Colours did not start.');
        await runtimeState.ready;
        const { addCharacter, updateCharList } = await import(`${path}/ui.js`);
        addCharacter('Default', '#88bbff');
        (await import(`${path}/state.js`)).characterColors.default.keep = false;
        updateCharList();
    }, coloursPath);
    return page;
}

test('a Dialogue Colours character called Default keeps its name in the legend and in a message', async ({ app }) => {
    const page = await openWithColouredDefault(app);
    await page.evaluate(() => {
        const toggle = document.querySelector('#dc-legend');
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change'));
        document.querySelector('#dc-add-name').value = 'Default';
        document.querySelector('#dc-add-btn').click();
    });
    await expect.soft(page.locator('.toast-info .toast-message', { hasText: 'steht schon in der Liste' })).toHaveText('Default steht schon in der Liste.');
    const name = page.locator('#dc-legend-float .dc-legend-name', { hasText: /^(Default|Standard)$/ });
    await expect(name).toBeVisible();
    await expect.soft(name).toHaveText('Default');
});

test('deleting a Dialogue Colours character asks by name and says in German that it is gone', async ({ app }) => {
    const page = await openWithColouredDefault(app);
    await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/sillytavern-character-colors'));
    const row = page.locator('#dc-char-list .dc-char[data-key="default"]');
    await row.locator('.dc-more').click();
    await row.locator('.dc-del').click();
    await expect.soft(page.locator('.dc-dialog .dc-dialog-title')).toHaveText('Default löschen?');
    await page.locator('.dc-dialog [data-dialog-value="confirm"]').click();
    await expect(page.locator('.dc-undo-message')).toHaveText('Figur entfernt.');
    await expect(row).toHaveCount(0);
});

// ---- Prompt Tags ----

async function openPromptTags(app, typed = 'Continue') {
    const account = await openGerman(app, saved => {
        saved.extension_settings.promptTags = {
            schemaVersion: 2, enabled: true, activeProfile: 'Default', activeProfileId: 'profile-supplied',
            profiles: { Default: { id: 'profile-supplied', rules: {} }, [typed]: { id: 'profile-typed', rules: {} } },
            storyStringBackups: {}, storyStringBackup: null, deletedProfileIds: [], deletedProfileNames: [],
        };
    });
    const page = await openPage(account);
    await openCharacter(page, account);
    await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/Neconyan-PromptTags'));
    // The supplied profile is German on both sides: from here on the page localiser has had its turn with the menu.
    await expect(page.locator('#promptTags-editor-profile option[value="Default"]')).toHaveText('Standard');
    const field = scope => page.locator('.promptTags-scope-field', { has: page.locator(`#promptTags-${scope}-profile`) });
    return {
        page,
        menu: page.locator('#promptTags-editor-profile'),
        assign: (scope, profile) => choose(page, `#promptTags-${scope}-profile`, profile),
        note: scope => field(scope).locator('.promptTags-scope-note'),
        stored: () => page.evaluate(() => {
            const context = window.SillyTavern.getContext();
            const settings = context.extensionSettings.promptTags;
            return { names: Object.keys(settings.profiles).sort(), active: settings.activeProfile, chat: context.chatMetadata.promptTags?.profileId };
        }),
    };
}

test('a Prompt Tags profile called Continue keeps its name in the menu and in the notes', async ({ app }) => {
    const { menu, assign, note, stored } = await openPromptTags(app);
    await expect.soft(menu.locator('option[value="Continue"]')).toHaveText('Continue');
    await assign('default', 'Continue');
    await expect.soft(note('default')).toHaveText('Aktive Quelle: „Continue“.');
    await assign('chat', 'Default');
    // The profile is a name, the scope is the app's own word.
    await expect.soft(note('default')).toHaveText('„Continue“ zugewiesen, verdeckt von: Dieser Chat.');
    expect(await stored()).toEqual({ names: ['Continue', 'Default'], active: 'Continue', chat: 'profile-supplied' });
});

test('the Prompt Tags profile that comes with the app is shown in German and saved as Default', async ({ app }) => {
    const { menu, assign, note, stored } = await openPromptTags(app);
    await expect(menu.locator('option[value="Default"]')).toHaveText('Standard');
    await expect(menu).toHaveValue('Default');
    await assign('chat', 'Default');
    await expect(note('chat')).toHaveText('Aktive Quelle: „Standard“.');
    expect(await stored()).toEqual({ names: ['Continue', 'Default'], active: 'Default', chat: 'profile-supplied' });
});

test('the questions before resetting and deleting a Prompt Tags profile show its name as plain text', async ({ app }) => {
    const name = '<b>x</b> & "y"';
    const { page, menu, stored } = await openPromptTags(app, name);
    const question = openQuestion(page);
    await choose(page, '#promptTags-editor-profile', name);
    await expect(menu).toHaveValue(name);

    await press(page, '.promptTags-profile-actions button:has(.fa-rotate-left)');
    await expect(question).toBeVisible();
    await expect.soft(question).toContainText(name);
    await expect.soft(question.locator('b')).toHaveCount(0);
    await answer(page, '.popup-button-cancel');

    await press(page, '.promptTags-profile-actions button:has(.fa-trash)');
    await expect(question).toBeVisible();
    await expect.soft(question).toContainText(name);
    await expect.soft(question.locator('b')).toHaveCount(0);
    await answer(page, '.popup-button-ok');
    expect((await stored()).names).toEqual(['Default']);
});

// ---- BotSearcher ----

async function openBotSearcher(app, names) {
    const account = await openGerman(app);
    // The routes go on the context before the page opens: BotSearcher asks /healthz at start-up and keeps the answer for a minute.
    const base = `**/api/plugins/${PLUGIN_ID}`;
    const items = names.map((name, index) => ({
        id: `card-${index}`, source: 'charactertavern', name, creator: 'Mara', tags: ['Default'], contentRating: 'sfw', stats: {},
    }));
    await account.context.route(`${base}/healthz`, route => route.fulfill({ json: {
        protocol: PROTOCOL_VERSION,
        sources: [{
            id: 'charactertavern', label: 'Character Tavern', tier: 1, state: 'up', clientHosts: ['character-tavern.com'],
            capabilities: {
                search: true, query: true, urlImport: true, sorts: ['latest'], paging: 'cursor',
                filters: [{ key: 'tags', type: 'tags', label: 'Has all of these tags', placeholder: 'Elf, Romance' }],
            },
        }],
    } }));
    await account.context.route(`${base}/search`, route => route.fulfill({ json: { items, nextCursor: null, total: items.length } }));
    await account.context.route(`${base}/thumb**`, route => route.fulfill({ status: 404, body: '' }));
    await account.context.route(`${base}/card`, route => {
        const { id } = route.request().postDataJSON();
        return route.fulfill({ headers: { 'X-SBBS-Card-Kind': 'json' }, json: {
            spec: 'chara_card_v2', spec_version: '2.0',
            data: {
                name: items.find(item => item.id === id).name, description: 'A harbour fixture.', personality: '', scenario: '', first_mes: 'Hello.',
                mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [],
                creator: 'Mara', character_version: '', extensions: {},
            },
        } });
    });
    const page = await openPage(account);
    await page.evaluate(async () => {
        const client = '/scripts/extensions/third-party/Neconyan-BotSearcher/client';
        (await import(`${client}/settings.js`)).updateSettings({ defaultSource: 'charactertavern', enabledSources: ['charactertavern'] });
        void (await import(`${client}/browser.js`)).openBrowser();
    });
    await expect(page.locator('.popup:has(#sbbs_query)')).not.toHaveAttribute('opening');
    await expect(page.locator('#sbbs_grid .sbbs-card')).toHaveCount(names.length);
    return page;
}

test('a BotSearcher card and tag called Default keep their names beside the translated words', async ({ app }) => {
    const page = await openBotSearcher(app, ['Default', '']);
    const cards = page.locator('#sbbs_grid .sbbs-card');
    // The card without a name first: once it is German, the page localiser has had its turn with the cards.
    await expect(cards.nth(1).locator('.sbbs-card-name')).toHaveText('Ohne Titel');
    const card = cards.first();
    await expect.soft(card.locator('.sbbs-card-name')).toHaveText('Default');
    const tag = card.locator('.sbbs-card-tag-button');
    await expect.soft(tag).toHaveText('Default');
    await expect.soft(tag).toHaveAttribute('aria-label', 'Nach Tag Default filtern');

    const shortlist = card.locator('.sbbs-shortlist-toggle');
    await expect.soft(shortlist).toHaveText('Merkliste');
    await expect.soft(shortlist).toHaveAttribute('aria-label', 'Default vormerken');
    await shortlist.click();
    await page.locator('#sbbs_shortlist_count').click();
    const review = page.locator('#sbbs_shortlist_items .sbbs-shortlist-review');
    await expect(review).toBeVisible();
    await expect.soft(review).toHaveText('Prüfen');
    await expect.soft(review).toHaveAttribute('aria-label', 'Default prüfen');
});

test('the tooltip of a BotSearcher bookmark button stays German after a click', async ({ app }) => {
    const page = await openBotSearcher(app, ['Harbour Anna', 'Harbour Ben']);
    const bookmark = page.locator('#sbbs_grid .sbbs-bookmark-toggle');
    await expect(bookmark.first()).toHaveAttribute('title', 'Lesezeichen setzen');
    await bookmark.first().click();
    await expect(bookmark.first()).toHaveAttribute('aria-pressed', 'true');
    await expect.soft(bookmark.first()).toHaveAttribute('title', 'Lesezeichen entfernen');
    // One click refreshes the button of every card.
    await expect.soft(bookmark.nth(1)).toHaveAttribute('title', 'Lesezeichen setzen');
});

test('BotSearcher counts one and five imported cards in German', async ({ app }) => {
    const page = await openBotSearcher(app, ['Default', 'Harbour Anna', 'Harbour Ben', 'Harbour Cleo', 'Harbour Dora', 'Harbour Emil']);
    const summary = page.locator('#sbbs_intake .sbbs-bulk > .sbbs-state');

    await page.locator('#sbbs_grid .sbbs-shortlist-toggle').first().click();
    await page.locator('#sbbs_shortlist_count').click();
    await page.locator('#sbbs_shortlist_import').click();
    await page.locator('.sbbs-bulk-start').click();
    await expect(page.locator('.sbbs-bulk-row[data-state="imported"]')).toHaveCount(1, { timeout: 60000 });
    await expect.soft(summary).toHaveText('Importiert: 1');
    await page.locator('.sbbs-bulk .sbbs-back').click();

    // All six, so the one from before is counted as already there.
    await page.locator('#sbbs_select_toggle').click();
    await page.locator('#sbbs_select_all').click();
    await page.locator('#sbbs_import_selected').click();
    await page.locator('.sbbs-bulk-start').click();
    await expect(page.locator('.sbbs-bulk-row[data-state="imported"]')).toHaveCount(5, { timeout: 90000 });
    await expect.soft(summary).toHaveText('Importiert: 5 · Schon in deiner Sammlung: 1');
});

// ---- Meower ----

async function openMeower(app, { withPersona = false, timeline = 'Harbour timeline' } = {}) {
    const account = await openGerman(app, saved => {
        if (!withPersona) return;
        saved.user_avatar = 'default.png';
        saved.power_user.personas['default.png'] = 'Fixture user';
        saved.power_user.persona_descriptions['default.png'] = { description: 'A fixture botanist.' };
    });
    const store = await (await account.context.request.get('/api/plugins/hopper/store')).json();
    store.settings = normalizeSettings({
        profileId: 'durable', activeSessionId: 'one',
        profiles: { [`character:${account.avatar}`]: { name: 'Default', handle: 'default', bio: 'Keeps the light.', location: 'Harbour' } },
        quotas: { posts: 1, replies: 0, reposts: 0, likes: 0 },
        sessions: { one: normalizeSession({
            id: 'one', name: timeline, invited: [account.avatar], ambient: false, ...(withPersona ? { personaId: account.personaId } : {}),
        }, 'one') },
    });
    store.feeds = { one: { version: 1, epoch: 'fixture', posts: [], interactions: [] } };
    await account.post('/api/plugins/hopper/store', store);
    const page = await openPage(account);
    await page.evaluate(async () => (await import('/scripts/extensions/third-party/Neconyan-Hopper/src/ui.js')).openFeed());
    await expect(page.locator('.sbtw-shell [data-focus-key="refresh"]').first()).toBeEnabled();
    return { account, page };
}

test('Meower names a character called Default as written after a refresh and after a new profile', async ({ app }) => {
    const { account, page } = await openMeower(app);
    const reply = content => { app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify(content) } }] }; };
    const control = key => page.locator(`.sbtw-shell [data-focus-key="${key}:character:${account.avatar}"]`).first();
    const notice = page.locator('.toast-success .toast-message');

    reply({ posts: [{ authorHandle: 'default', tempId: 'one', content: 'The lamp is lit.' }], interactions: [], strangers: [], follows: [], trends: [] });
    await page.locator('.sbtw-shell [data-focus-key="refresh"]').first().click();
    await expect(control('name')).toBeVisible({ timeout: 60000 });
    await expect.soft(notice).toContainText('Neue Beiträge: 1 (Default)');

    await control('name').click();
    await page.evaluate(() => globalThis.toastr.remove());
    reply({ profiles: [{ entityId: account.avatar, name: 'Default', handle: 'lamp_keeper', bio: 'Still keeps the light.', location: 'Harbour' }] });
    await control('rewrite-profile').click();
    await expect(notice).toHaveText('Neues Profil: Default @lamp_keeper', { timeout: 60000 });
});

test('Meower keeps "Profile" for several and "Profil" for one, also after the page has looked again', async ({ app }) => {
    const { page } = await openMeower(app, { withPersona: true });
    // The page's localiser works through new texts in order: once a caption added later has changed, it has seen everything before it.
    const localiserIsDone = async () => {
        await page.evaluate(() => {
            document.getElementById('meower-probe')?.remove();
            const probe = document.createElement('span');
            probe.id = 'meower-probe';
            probe.textContent = 'Default';
            document.body.append(probe);
        });
        await expect(page.locator('#meower-probe')).toHaveText('Standard');
    };

    const menu = page.locator('.sbtw-shell .sbtw-nav [data-focus-key="nav:profile"]').first();
    await expect(menu).toBeEnabled();
    await localiserIsDone();
    await expect.soft(menu.locator('.sbtw-nav-label')).toHaveText('Profil');
    await expect.soft(menu).toHaveAttribute('aria-label', 'Profil');
    await expect.soft(menu).toHaveAttribute('title', 'Profil');

    await page.locator('.sbtw-shell button:has(.fa-gear)').first().click();
    const upkeep = page.locator('.sbtw-settings-group').filter({ has: page.locator('[data-focus-key="group:Cast upkeep"]') });
    await upkeep.locator('summary').click();
    const label = upkeep.locator('.sbtw-field-label').first();
    await expect(label).toBeVisible();
    await localiserIsDone();
    await expect(label).toHaveText('Profile');
});

test('Meower says in German why a draft could not be saved', async ({ app }) => {
    const { page } = await openMeower(app, { withPersona: true });
    // A known error that carries a value of its own: only its pattern is in the dictionary, not this exact text.
    await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('hopper:draft:')) throw new Error('Could not save or read Meower storage (503).');
            return original.call(this, key, value);
        };
    });
    await page.locator('.sbtw-shell .sbtw-composer textarea.sbtw-composer-input').fill('The lamp is out.');
    await expect(page.locator('.sbtw-composer .sbtw-save-status'))
        .toHaveText('Dein Entwurf wurde hier nicht gespeichert. Lass den Tab offen. Der Meower-Speicher antwortet nicht (503).');
});

test('the question before deleting a Meower timeline shows its name as plain text', async ({ app }) => {
    const name = '<b>x</b> & "y"';
    const { page } = await openMeower(app, { timeline: name });
    await page.locator('.sbtw-shell button:has(.fa-gear)').first().click();
    await page.locator('.sbtw-danger-zone button:has(.fa-trash)').click();
    const question = openQuestion(page);
    await expect(question).toBeVisible();
    await expect.soft(question.locator('h3')).toContainText(name);
    await expect.soft(question.locator('b')).toHaveCount(0);
    await answer(page, '.popup-button-cancel');
});
