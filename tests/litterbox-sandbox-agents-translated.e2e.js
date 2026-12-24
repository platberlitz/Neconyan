/* global globalThis, document, window */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { expect } from '@playwright/test';
import { checkResponse } from '../src/device-sync/network.js';
import { MODEL, send, test } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';

const syncUnfinished = 'The sync server returned an unexpected response, so this sync may not have finished. You can safely sync again.';
const mayHaveProcessed = 'The provider may still have processed this request, so it was not retried automatically.';
const stepStopped = 'A reply step stopped before it finished.';
const closedEarly = 'The connection to your model provider closed before a complete reply was received.';
const keyRefused = 'The endpoint rejected the API key (HTTP ${0}). Check the key saved for this profile.';
const NAME = 'Keep: 30 days';

// Every caption these cases read is here, in words no real language file uses, so a failure is never just a missing translation.
const captions = {
    'Default': 'Standard',
    // Litterbox
    // A trap: an item called "Keep: 30 days" must never be read as this sentence.
    'Keep: ${0}': 'Falle: ${0}',
    'scoped.count.litterbox_move_characters_one': '${0} Testfigur in den Testkorb legen?',
    'scoped.count.litterbox_move_characters_other': '${0} Testfiguren in den Testkorb legen?',
    'scoped.count.litterbox_keep_one_one': 'Du bekommst sie noch ${0} Testtag lang zurück.',
    'scoped.count.litterbox_keep_one_other': 'Du bekommst sie noch ${0} Testtage lang zurück.',
    'scoped.count.litterbox_keep_many_one': 'Du bekommst alle noch ${0} Testtag lang zurück.',
    'scoped.count.litterbox_keep_many_other': 'Du bekommst alle noch ${0} Testtage lang zurück.',
    'scoped.count.litterbox_moved_one': '${0} Testding liegt im Testkorb.',
    'scoped.count.litterbox_moved_other': '${0} Testdinge liegen im Testkorb.',
    'scoped.count.litterbox_together_one': 'Zusammen gelöscht: ${0} Testding',
    'scoped.count.litterbox_together_other': 'Zusammen gelöscht: ${0} Testdinge',
    'scoped.count.litterbox_days_one': '${0} Testtag',
    'scoped.count.litterbox_days_other': '${0} Testtage',
    'scoped.count.litterbox_days_left_one': 'noch ${0} Testtag',
    'scoped.count.litterbox_days_left_other': 'noch ${0} Testtage',
    'scoped.count.litterbox_older_one': '${0} Testding ist älter als ${1} und geht morgen.',
    'scoped.count.litterbox_older_other': '${0} Testdinge sind älter als ${1} und gehen morgen.',
    'Also move their chats to the Litterbox': 'Auch die Testchats hineinlegen',
    'Move to Litterbox': 'Hineinlegen',
    // Five short words with a key of their own. The plain ones are traps: they show up where an own key is missing.
    'scoped.litterbox.keep': 'Dalassen',
    'Keep': 'Falle Keep',
    'Delete for good': 'Ganz weg damit',
    '${0} moved to the Litterbox.': '${0} liegt jetzt im Testkorb.',
    'Undo': 'Doch nicht',
    'Character': 'Testfigur',
    'deleted today': 'heute weggelegt',
    'Restore all': 'Alle zurückholen',
    'scoped.litterbox.restore': 'Zurückholen',
    'Restore': 'Falle Restore',
    'scoped.litterbox.never': 'Im Test nie',
    'Never': 'Falle Never',
    'scoped.litterbox.custom': 'Eigene Testfrist',
    'Custom': 'Falle Custom',
    'Delete now': 'Sofort weg',
    'scoped.litterbox.restore_named': '${0} zurückholen',
    'scoped.litterbox.delete_now_named': '${0} sofort wegwerfen',
    'scoped.litterbox.not_restored': '${0} kam nicht zurück',
    'scoped.litterbox.keep_timer': 'Bei ${0} bleiben',
    'Shorten the timer?': 'Testfrist kürzen?',
    'Shorten timer': 'Kürzen',
    'Download files': 'Testdateien laden',
    'The kept copy of ${0} is damaged, so it cannot be restored.': 'Die Testkopie von ${0} ist kaputt.',
    // Image Sandbox
    'scoped.sandbox.change': 'Umstellen',
    'scoped.sandbox.recent': 'Letzte Testbilder',
    'Recent': 'Falle Recent',
    'scoped.sandbox.add_to_queue': 'Hinten anstellen',
    'scoped.sandbox.vary_nothing': 'Gar nichts',
    'scoped.sandbox.picture_number': 'Testbild Nr. ${0}',
    'scoped.sandbox.left_picture': 'Testbild links',
    'scoped.sandbox.right_picture': 'Testbild rechts',
    'scoped.count.sandbox_images_one': '${1} Testbild',
    'scoped.count.sandbox_images_other': '${1} Testbilder',
    'scoped.count.sandbox_add_prompts_one': '${0} Testprompt anstellen?',
    'scoped.count.sandbox_add_prompts_other': '${0} Testprompts anstellen?',
    'scoped.count.sandbox_prompts_added_one': '${0} Testprompt wartet.',
    'scoped.count.sandbox_prompts_added_other': '${0} Testprompts warten.',
    'scoped.count.sandbox_no_room_one': '${0} Testbild passt nicht mehr hinein.',
    'scoped.count.sandbox_no_room_other': '${0} Testbilder passen nicht mehr hinein.',
    'Oil Painting': 'Testgemälde',
    'scoped.qig.style_macro': 'Ganz nah dran',
    'Macro': 'Falle Macro',
    'Custom API': 'Eigener Bilddienst',
    'scoped.sandbox.waiting': 'Steht hinten an',
    'Waiting': 'Falle Waiting',
    'scoped.sandbox.drawing': 'Entsteht gerade',
    'Drawing': 'Falle Drawing',
    // Connections
    [keyRefused]: 'Der Testserver will diesen Schlüssel nicht (HTTP ${0}).',
    'Connected without model list. Requests may fail.': 'Verbunden, aber ohne Testliste.',
    'Custom endpoint': 'Eigener Testserver',
    // Agents
    'prompt rewrite failed via the main model: ${0}': 'Umschreiben mit dem Hauptmodell ging schief: ${0}',
    'prompt rewrite failed via the main model.': 'Umschreiben mit dem Hauptmodell ging schief.',
    'prompt rewrite failed via profile "${0}": ${1}': 'Umschreiben mit „${0}“ ging schief: ${1}',
    'Failed to save agent ${0}.': 'Der Testagent ${0} wurde nicht gespeichert.',
    'scoped.count.ica_now_together_one': '${0} Testbegleiter teilt sich eine Anfrage.',
    'scoped.count.ica_now_together_other': '${0} Testbegleiter teilen sich eine Anfrage.',
    'scoped.count.ica_now_apart_one': '${0} Testbegleiter fragt für sich allein.',
    'scoped.count.ica_now_apart_other': '${0} Testbegleiter fragen jeder für sich.',
    // Companion cards
    'Ready': 'Testbereit',
    'Running': 'Schreibt gerade',
    'Error': 'Testfehler',
    'Main model': 'Testhauptmodell',
    'Companion notes': 'Testnotizen',
    'Companion is writing a note.': 'Hier entsteht eine Testnotiz.',
    'Companion run failed.': 'Der Testlauf ging schief.',
    'No note returned.': 'Es kam keine Testnotiz.',
    'Regenerate companion note': 'Testnotiz neu schreiben',
    'Fix this companion note with strict output enforcement': 'Testnotiz streng ausbessern',
    'Fix companion note': 'Testnotiz ausbessern',
    'Edit companion note': 'Testnotiz ändern',
    'Copy companion note': 'Testnotiz abschreiben',
    'Delete companion note': 'Testnotiz wegwerfen',
    'Send companion note to lorebook': 'Testnotiz ins Testbuch legen',
    'Stop this companion': 'Diesen Testlauf anhalten',
    // Plot Compass
    'Global': 'Überall',
    'This character card': 'Nur diese Testkarte',
    'This chat only': 'Nur dieser Testchat',
    'More objectives': 'Weitere Testziele',
    'Optional': 'Kein Muss',
    'Character objectives': 'Testziele der Figuren',
    'Short-term objectives': 'Nahe Testziele',
    'Long-term objectives': 'Ferne Testziele',
    'What do the characters want?': 'Was wollen die Testfiguren?',
    'What should happen in the next few scenes?': 'Was kommt in den nächsten Testszenen?',
    'Where is the story heading over time?': 'Wohin führt die Testgeschichte?',
    'Where should the story go?': 'Wo soll es im Test hingehen?',
    'Open a chat to set this objective': 'Öffne dafür einen Testchat',
    'Enabled objectives add together. Empty objectives do nothing. Save and run to apply changes.': 'Alle Testziele zählen zusammen.',
    'Save objectives and run Plot Compass': 'Testziele sichern und loslegen',
    'Save and run': 'Sichern und los',
    'scoped.ica.plot_include_global': 'Überall gültiges Testziel nutzen',
    'scoped.ica.plot_edit_global': 'Überall gültiges Testziel',
    'scoped.ica.plot_include_character': 'Testziel der Karte nutzen',
    'scoped.ica.plot_edit_character': 'Testziel der Karte',
    'scoped.ica.plot_include_chat': 'Testziel des Chats nutzen',
    'scoped.ica.plot_edit_chat': 'Testziel des Chats',
    // Trope Guard
    'Enabled lists add together. Empty lists do nothing. Save and run to apply changes.': 'Alle Testlisten zählen zusammen.',
    'Quick add to': 'Schnell dazu in',
    'Add': 'Dazu',
    'Add a trope': 'Ein Testklischee dazu',
    'Add trope': 'Testklischee dazu',
    'Remove trope': 'Testklischee weg',
    'Common tropes': 'Bekannte Testklischees',
    'Rewrite a reply automatically when a trope slips in': 'Antworten mit Testklischees selbst umschreiben',
    'Save trope lists and run Trope Guard': 'Testlisten sichern und prüfen',
    'scoped.ica.trope_include_global': 'Überall gültige Testliste nutzen',
    'scoped.ica.trope_edit_global': 'Überall gültige Testliste',
    'scoped.ica.trope_include_character': 'Testliste der Karte nutzen',
    'scoped.ica.trope_edit_character': 'Testliste der Karte',
    'scoped.ica.trope_include_chat': 'Testliste des Chats nutzen',
    'scoped.ica.trope_edit_chat': 'Testliste des Chats',
    // Dice Roller
    'Roll here, then add the result to your message or send it to the story.': 'Erst testwürfeln, dann verwenden.',
    'Tap the dice to roll': 'Zum Testwürfeln antippen',
    'What are you attempting?': 'Was probierst du im Test?',
    'Pick the lock, charm the guard...': 'Das Testschloss knacken ...',
    'Target number': 'Testzielzahl',
    'Set your own target number': 'Eine eigene Testzielzahl setzen',
    'Roll once': 'Ein Testwurf',
    'Roll twice and keep the higher total': 'Zwei Testwürfe, der höhere zählt',
    'Roll twice and keep the lower total': 'Zwei Testwürfe, der niedrigere zählt',
    'Roll options': 'Testwurf einstellen',
    'Critical rolls': 'Besondere Testwürfe',
    'Partial successes': 'Halbe Testerfolge',
    'Roll when the Companion panel opens': 'Beim Öffnen testwürfeln',
    'Auto roll': 'Selbst testwürfeln',
    'Auto send': 'Selbst abschicken',
    'Add to message': 'In die Testnachricht',
    'Send': 'Abschicken',
    'Roll the dice': 'Testwürfel werfen',
    'All dice on their highest face is a critical success; all ones is a critical failure': 'Lauter Höchstzahlen sind ein Glücksfall im Test',
    'Just missing the target still succeeds, with a cost': 'Knapp daneben gilt im Test auch, kostet aber etwas',
    'Roll straight away the first time the dice appear in a panel or window': 'Beim ersten Anblick gleich testwürfeln',
    'Roll fresh dice by themselves after every reply, so a roll is always waiting for your next message': 'Nach jeder Testantwort neu würfeln',
    'Put the waiting roll after each message you send, without adding it to the message box': 'Den wartenden Testwurf an jede Nachricht hängen',
    'Put the result in the message box so you can add to it': 'Den Testwurf ins Nachrichtenfeld legen',
    'Send the result to the story now': 'Den Testwurf jetzt in die Geschichte schicken',
    'scoped.dice.die': 'Testwürfelart',
    'scoped.dice.count': 'Testwürfelzahl',
    'scoped.dice.bonus': 'Testbonus',
    'scoped.dice.difficulty': 'Testhärte',
    'scoped.dice.easy': 'Kinderleicht',
    'scoped.dice.normal': 'Testüblich',
    'scoped.dice.normal_difficulty': 'Teststandard',
    'scoped.dice.hard': 'Ganz schön schwer',
    'scoped.dice.extreme': 'Kaum zu schaffen',
    'scoped.dice.custom': 'Selbst gewählt',
    'scoped.dice.luck': 'Testglück',
    'scoped.dice.advantage': 'Mit Rückenwind',
    'scoped.dice.disadvantage': 'Mit Gegenwind',
    'scoped.dice.less_dice': 'Ein Testwürfel weniger',
    'scoped.dice.more_dice': 'Ein Testwürfel mehr',
    'scoped.dice.less_bonus': 'Testbonus kleiner',
    'scoped.dice.more_bonus': 'Testbonus größer',
    'scoped.dice.target': 'Du brauchst im Test ${0}+ (${1}, ${2}-${3})',
    // Conversation
    'scoped.conversation.name_writing': '${0} tippt im Test ...',
    'scoped.count.conversation_pals_one': '${0} Testfreund kann mitreden',
    'scoped.count.conversation_pals_other': '${0} Testfreunde können mitreden',
    'scoped.count.conversation_pals_sentence_one': '${0} Testfreund kann mitreden.',
    'scoped.count.conversation_pals_sentence_other': '${0} Testfreunde können mitreden.',
    'More actions': 'Noch mehr Tests',
    'Edit Conversation message': 'Testnachricht ändern',
    'Edit': 'Umtexten',
    'Rewrite reply with AI': 'Testantwort umschreiben',
    'Reply': 'Darauf antworten',
    'Copy message': 'Testnachricht abschreiben',
    'Pin message': 'Testnachricht anheften',
    'Branch from here': 'Ab hier abzweigen',
    'Speak': 'Vorlesen lassen',
    'Regenerate message': 'Testnachricht neu schreiben',
    'Delete message': 'Testnachricht wegwerfen',
    'scoped.games.name_chess': 'Testkönigsspiel',
    'Chess': 'Falle Chess',
    'scoped.games.name_connect_four': 'Vier Teststeine',
    'Connect Four': 'Falle Connect Four',
    'scoped.games.name_minesweeper': 'Testminenfeld',
    'Minesweeper': 'Falle Minesweeper',
    'scoped.games.name_picross': 'Testrasterbild',
    'Picross': 'Falle Picross',
    'Started a ${0} puzzle.': '${0} hat im Test begonnen.',
    '${0} in progress': '${0} läuft im Test',
    // Bulk tags
    'scoped.count.bulk_tags_characters_one': 'Schildchen von ${0} Testfigur',
    'scoped.count.bulk_tags_characters_other': 'Schildchen von ${0} Testfiguren',
    'scoped.count.bulk_tags_groups_one': 'Schildchen von ${0} Testgruppe',
    'scoped.count.bulk_tags_groups_other': 'Schildchen von ${0} Testgruppen',
    'Add or remove the mutual tags of all selected characters. Import all or existing tags for all selected characters.': 'Gemeinsame Schildchen der Testfiguren.',
    'Add or remove the mutual tags of all selected groups.': 'Gemeinsame Schildchen der Testgruppen.',
    'Remove all tags from the selected characters': 'Alle Schildchen der Testfiguren abreißen',
    'Remove all tags from the selected groups': 'Alle Schildchen der Testgruppen abreißen',
    'Remove all mutual tags from the selected characters': 'Gemeinsame Schildchen der Testfiguren abreißen',
    'Remove all mutual tags from the selected groups': 'Gemeinsame Schildchen der Testgruppen abreißen',
    // Replies and device sync
    [stepStopped]: 'Ein Testschritt blieb stehen.',
    [closedEarly]: 'Der Testanbieter legte zu früh auf.',
    [mayHaveProcessed]: 'Vielleicht lief die Testanfrage trotzdem durch.',
    'The text written so far was saved in this chat.': 'Der bisherige Testtext steht im Chat.',
    'Reply interrupted': 'Testantwort unterbrochen',
    [syncUnfinished]: 'Der Testabgleich ist vielleicht nicht fertig. Gleiche ruhig noch einmal ab.',
};

test.beforeEach(() => test.setTimeout(240000));

async function openGerman(app, options = {}) {
    const account = await app.account({ seedConversation: false, ...options });
    await account.context.addInitScript(() => globalThis.localStorage.setItem('language', 'de-de'));
    await account.context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...captions } });
    });
    return account;
}

async function openPage(account, options = { workspace: false }) {
    const page = await account.open(options);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    // Proof that the page localiser and the dictionary above are at work: an unmarked "Default" does become "Standard".
    await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.id = 'litterbox-sandbox-agents-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#litterbox-sandbox-agents-probe')).toHaveText('Standard');
    return page;
}

async function createCharacter(account, name) {
    const response = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: name, description: `${name} drinks at the harbour.`, first_mes: `Hello from ${name}.` } });
    expect(response.ok()).toBe(true);
    return response.text();
}

/** Keeps every message the app hands to a toast, before the page localiser can touch the finished toast. */
const recordToasts = page => page.evaluate(() => {
    window.shownToasts = [];
    for (const type of ['success', 'info', 'warning', 'error']) {
        const show = window.toastr[type].bind(window.toastr);
        window.toastr[type] = (message, title, ...rest) => {
            window.shownToasts.push({ type, message: String(message ?? ''), title: String(title ?? '') });
            return show(message, title, ...rest);
        };
    }
});
const shownToasts = page => page.evaluate(() => window.shownToasts);

// ---- Litterbox ----

const ASK = 'dialog.popup[open]:has(.nn-litterbox-gone)';
const SURE = 'dialog.popup[open]:has(.nn-litterbox-danger)';
const plain = text => text.replaceAll('\u00a0', ' ').trim();

async function openWithLitterbox(account) {
    const page = await openPage(account);
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn()), { timeout: 30000 }).toBe(true);
    return page;
}

async function openLitterbox(page) {
    await page.evaluate(() => { void import('/scripts/litterbox/index.js').then(module => module.openLitterbox()); });
    const screen = page.locator('.nn-litterbox-dialog');
    await expect(screen).toBeVisible();
    return screen;
}

/** With a saved chat open, a delete does not ask about an unsaved one first. The delete closes that chat. */
const openCharacter = (page, avatar) => page.evaluate(async avatar => {
    const core = await import('/script.js');
    await core.getCharacters();
    await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
}, avatar);

const deleteTogether = (page, avatars) => page.evaluate(async avatars => {
    const core = await import('/script.js');
    const { BulkEditOverlay } = await import('/scripts/BulkEditOverlay.js');
    await core.getCharacters();
    const overlay = new BulkEditOverlay();
    overlay.selectedCharacters.splice(0, Infinity, ...avatars.map(avatar => core.characters.findIndex(character => character.avatar === avatar)));
    void overlay.handleContextMenuDelete();
}, avatars);

test('deleting one and three characters: question, toast and list are German, and "Keep: 30 days" keeps its name', async ({ app }) => {
    const account = await openGerman(app);
    const single = await createCharacter(account, NAME);
    const several = [];
    for (const name of ['Kit', 'Mira', 'Pip']) several.push(await createCharacter(account, name));
    const page = await openWithLitterbox(account);

    const ask = page.locator(ASK);
    const toast = page.locator('#toast-container .toast:has(.nn-litterbox-toast-actions) .toast-message > span');
    await openCharacter(page, account.avatar);
    await deleteTogether(page, [single]);
    await expect(ask).toBeVisible();
    await expect.soft(ask.locator('h3')).toHaveText('1 Testfigur in den Testkorb legen?');
    await expect.soft(ask.locator('.nn-litterbox-ask > p')).toHaveText('Du bekommst sie noch 30 Testtage lang zurück.');
    await expect.soft(ask.locator('.checkbox_label span')).toHaveText('Auch die Testchats hineinlegen');
    await expect.soft(ask.locator('.popup-button-cancel')).toHaveText('Dalassen');
    await ask.locator('.popup-button-ok').click();
    await expect(toast).toHaveCount(1);
    await expect.soft(toast).toHaveText(`${NAME} liegt jetzt im Testkorb.`);
    await page.evaluate(() => window.toastr.remove());

    await openCharacter(page, account.avatar);
    await deleteTogether(page, several);
    await expect(ask).toBeVisible();
    await expect.soft(ask.locator('h3')).toHaveText('3 Testfiguren in den Testkorb legen?');
    await expect.soft(ask.locator('.nn-litterbox-ask > p')).toHaveText('Du bekommst alle noch 30 Testtage lang zurück.');
    await ask.locator('.popup-button-ok').click();
    await expect(toast).toHaveCount(1);
    await expect.soft(toast).toHaveText('3 Testdinge liegen im Testkorb.');

    const screen = await openLitterbox(page);
    await expect(screen.locator('.nn-litterbox-row')).toHaveCount(4);
    await expect.soft(screen.locator('.nn-litterbox-group h4')).toHaveText('Zusammen gelöscht: 3 Testdinge');
    const row = screen.locator('.nn-litterbox-row').filter({ hasText: NAME });
    await expect(row.locator('strong')).toHaveText(NAME);
    expect.soft(plain(await row.locator('.nn-litterbox-text p').innerText())).toMatch(/^Testfigur · .+ · heute weggelegt · noch 30 Testtage$/);
    await expect.soft(row.locator('.nn-litterbox-actions button').first()).toHaveText('Zurückholen');
    await expect.soft(row.locator('.nn-litterbox-actions button').first()).toHaveAttribute('aria-label', `${NAME} zurückholen`);
    await expect.soft(row.locator('.nn-litterbox-actions button').last()).toHaveAttribute('aria-label', `${NAME} sofort wegwerfen`);
    // The timer counts days in both forms.
    const timer = screen.locator('.nn-litterbox-timer .nn-litterbox-buttons button');
    await expect(timer.first()).toBeVisible();
    await expect.soft(timer.nth(0)).toHaveText('1 Testtag');
    await expect.soft(timer.nth(1)).toHaveText('7 Testtage');
    await expect.soft(timer.nth(4)).toHaveText('Im Test nie');
    await expect.soft(timer.nth(5)).toHaveText('Eigene Testfrist');
});

test('a refused restore gives the server\'s reason in German', async ({ app }) => {
    const account = await openGerman(app);
    const avatar = await createCharacter(account, NAME);
    const { litterbox } = await account.post('/api/characters/delete', { avatar_url: avatar, delete_chats: true });
    expect(litterbox.id).toBeTruthy();
    let asked = 0;
    await account.context.route('**/api/litterbox/restore', route => {
        asked += 1;
        return route.fulfill({ status: 409, json: { code: 'LITTERBOX_PAYLOAD_DAMAGED', error: `The kept copy of ${NAME} is damaged, so it cannot be restored.` } });
    });
    const page = await openWithLitterbox(account);
    const screen = await openLitterbox(page);
    await screen.locator(`[data-litterbox-item="${litterbox.id}"] .nn-litterbox-actions button`).first().click();
    const dialog = page.locator('dialog.popup.nn-litterbox-choices[open]');
    await expect(dialog).toBeVisible();
    expect(asked).toBe(1);
    await expect.soft(dialog.locator('h3')).toHaveText(`${NAME} kam nicht zurück`);
    await expect.soft(dialog.locator('.nn-litterbox-ask p')).toHaveText(`Die Testkopie von ${NAME} ist kaputt.`);
});

test('a shorter timer asks in German about one and about five items', async ({ app }) => {
    const account = await openGerman(app);
    let due = 1;
    await account.context.route('**/api/litterbox/settings/save', route => route.fulfill({ json: { needsConfirm: true, due } }));
    const page = await openWithLitterbox(account);
    const screen = await openLitterbox(page);
    const sure = page.locator(SURE);
    for (const [count, sentence] of [[1, '1 Testding ist älter als 7 Testtage und geht morgen.'], [5, '5 Testdinge sind älter als 7 Testtage und gehen morgen.']]) {
        due = count;
        await screen.locator('.nn-litterbox-timer .nn-litterbox-buttons button').nth(1).click();
        await expect(sure).toBeVisible();
        await expect.soft(sure.locator('h3')).toHaveText('Testfrist kürzen?');
        await expect.soft(sure.locator('.nn-litterbox-ask p')).toHaveText(sentence);
        await expect.soft(sure.locator('.popup-button-cancel')).toHaveText('Bei 30 Testtage bleiben');
        await sure.locator('.popup-button-cancel').click();
        await expect(sure).toHaveCount(0);
    }
});

// ---- Image Sandbox ----

/** An account whose image service is a stand-in. While `server.hold` is set, it keeps every picture back until `release()`. */
async function openSandboxAccount(app) {
    const picture = await fs.readFile(new URL('../public/img/ai4.png', import.meta.url));
    const account = await openGerman(app, { configureSettings(saved) {
        saved.extension_settings['quick-image-gen'] = {
            _syncCacheId: randomUUID(), provider: 'local', setupWizardSeen: true, useLastMessage: false, useLLMPrompt: false,
            appendQuality: false, autoInsert: true, style: 'none', batchCount: 1, width: 512, height: 512, seed: 5,
            localType: 'a1111', localUrl: 'http://127.0.0.1:7860', a1111Model: 'fake.safetensors', prompt: 'live prompt',
        };
    } });
    const server = { hold: false, held: [], release() { server.hold = false; server.held.splice(0).forEach(answer => answer()); } };
    await account.context.route('**/sdapi/v1/**', async route => {
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
        if (['OPTIONS', 'HEAD'].includes(route.request().method())) return route.fulfill({ status: 204, headers });
        if (/\/(txt2img|img2img)/.test(route.request().url())) {
            if (server.hold) await new Promise(resolve => server.held.push(resolve));
            return route.fulfill({ headers, json: { images: [picture.toString('base64')], info: '{}' } }).catch(() => {});
        }
        return route.fulfill({ headers, json: route.request().url().includes('/progress') ? { progress: 0.4, eta_relative: 3, state: {} } : [] });
    });
    return { account, picture, server };
}

async function openSandbox(page) {
    await page.evaluate(() => window.NeconyanShell.openIncludedTool('image-sandbox'));
    const sandbox = page.locator('.qig-sandbox');
    await expect(sandbox).toBeVisible();
    const invite = page.locator('.neconyan-tool-tour-invite .menu_button').last();
    if (await invite.isVisible()) await invite.click();
    return sandbox;
}

test('the Sandbox buttons, a queue of three prompts and a full image list are German', async ({ app }) => {
    const { account, picture, server } = await openSandboxAccount(app);
    const page = await openPage(account);
    await recordToasts(page);
    const sandbox = await openSandbox(page);
    const action = name => sandbox.locator(`[data-action="${name}"]`).first();
    const tab = name => sandbox.locator(`#qig-sandbox-tab-${name}`);
    const messages = async () => (await shownToasts(page)).map(toast => toast.message);

    await expect.soft(action('change')).toHaveText('Umstellen');
    await expect.soft(action('queue')).toHaveText('Hinten anstellen');
    await expect(tab('recent')).toBeVisible();
    await expect.soft(tab('recent')).toContainText('Letzte Testbilder');
    await sandbox.locator('#qig-sandbox-prompt').fill('a quiet harbour');
    await action('generate').click();
    await expect(sandbox.locator('.qig-sandbox-result')).toBeVisible({ timeout: 30000 });
    // The strip appears with the second picture.
    await action('generate').click();
    await expect(sandbox.locator('.qig-sandbox-thumb')).toHaveCount(2, { timeout: 30000 });
    await expect.soft(sandbox.locator('.qig-sandbox-thumb').last()).toHaveAttribute('aria-label', 'Testbild Nr. 1');
    await sandbox.locator('[data-action="toggle"][data-open="more"]').click();
    await action('compare').click();
    const compare = page.locator('.qig-sandbox-compare');
    await expect(compare).toBeVisible();
    await expect.soft(compare).toContainText('Testbild links');
    await expect.soft(compare).toContainText('Testbild rechts');
    await page.keyboard.press('Escape');
    await expect(compare).toBeHidden();
    await tab('variations').click();
    const kind = sandbox.locator('[data-axis-kind="0"]');
    await expect(kind).toBeVisible();
    await expect.soft(kind.locator('option[value="none"]')).toHaveText('Gar nichts');
    await kind.selectOption('steps');
    await sandbox.locator('[data-axis="0"]').fill('20, 28, 36');
    await expect(sandbox.locator('#qig-sandbox-panel')).toContainText('3 ');
    await expect.soft(sandbox.locator('#qig-sandbox-panel')).toContainText('3 Testbilder');

    server.hold = true;
    await sandbox.locator('[data-file="prompts"]').setInputFiles({ name: 'prompts.txt', mimeType: 'text/plain', buffer: Buffer.from('a red boat\n\na blue boat\n\na green boat\n') });
    const confirm = page.locator('dialog.popup[open]').last();
    await expect(confirm).toBeVisible();
    await expect.soft(confirm.locator('.popup-content')).toContainText('3 Testprompts anstellen?');
    await confirm.locator('.popup-button-ok').click();
    await expect.poll(async () => (await messages()).length).toBeGreaterThan(0);
    expect.soft(await messages()).toContain('3 Testprompts warten.');

    const files = count => Array.from({ length: count }, (_, index) => ({ name: `input-${index}.png`, mimeType: 'image/png', buffer: picture }));
    for (const [extra, sentence] of [[17, '1 Testbild passt nicht mehr hinein.'], [3, '3 Testbilder passen nicht mehr hinein.']]) {
        const before = (await messages()).length;
        await sandbox.locator('[data-file="images"]').setInputFiles(files(extra));
        await expect.poll(async () => (await messages()).length, { timeout: 30000 }).toBeGreaterThan(before);
        expect.soft((await messages()).slice(before)).toContain(sentence);
    }
    server.release();
});

test('the lists of styles and services and the states of the queue stay German when the Sandbox draws them again', async ({ app }) => {
    const { account, server } = await openSandboxAccount(app);
    const page = await openPage(account);
    const sandbox = await openSandbox(page);
    const styles = sandbox.locator('select[data-override="style"]');
    const services = sandbox.locator('select[data-override="provider"]');
    const lists = async () => {
        await expect.soft(styles.locator('option[value="oilpainting"]')).toHaveText('Testgemälde');
        await expect.soft(styles.locator('option[value="macro"]')).toHaveText('Ganz nah dran');
        await expect.soft(services.locator('option[value="custom"]')).toHaveText('Eigener Bilddienst');
    };
    await expect(styles).toBeAttached();
    await lists();
    // Each of these paints the panel again over the list that is already there.
    for (const ratio of ['16:9', '1:1']) {
        const shape = sandbox.locator(`[data-action="aspect"][data-value="${ratio}"]`);
        await shape.click();
        await expect(shape).toHaveAttribute('aria-pressed', 'true');
        await lists();
    }
    await styles.selectOption('oilpainting');
    await lists();
    // Shown in German, saved under its own id.
    await expect(styles).toHaveValue('oilpainting');

    server.hold = true;
    await sandbox.locator('#qig-sandbox-prompt').fill('a quiet harbour');
    await sandbox.locator('[data-action="queue"]').first().click();
    await sandbox.locator('#qig-sandbox-prompt').fill('a loud harbour');
    await sandbox.locator('[data-action="queue"]').first().click();
    await sandbox.locator('#qig-sandbox-tab-queue').click();
    await expect(sandbox.locator('.qig-sandbox-state')).toHaveCount(2);
    await expect.soft(sandbox.locator('.qig-sandbox-state[data-state="running"]')).toHaveText('Entsteht gerade');
    await expect.soft(sandbox.locator('.qig-sandbox-state[data-state="queued"]')).toHaveText('Steht hinten an');
    server.release();
});

// ---- Connections ----

test('an endpoint that answers 401 shows a German status and reason', async ({ app }) => {
    const refusing = createServer((_request, response) => {
        response.writeHead(401, { 'Content-Type': 'application/json' });
        response.end('{"error":{"message":"bad key"}}');
    });
    refusing.listen(0, '127.0.0.1');
    await once(refusing, 'listening');
    try {
        const account = await openGerman(app, { activeConnection: true, configureSettings(saved) {
            saved.oai_settings.custom_url = `http://127.0.0.1:${refusing.address().port}/v1`;
        } });
        const page = await openPage(account);
        await recordToasts(page);
        const answered = page.waitForResponse('**/api/backends/chat-completions/status');
        await page.evaluate(() => document.getElementById('api_button_openai').click());
        const answer = await (await answered).json();
        expect(answer.message).toContain('HTTP 401');
        await expect.poll(async () => (await shownToasts(page)).filter(toast => toast.type === 'warning')).not.toEqual([]);
        // The toast's own words, not what the page localiser may make of them later.
        expect.soft((await shownToasts(page)).filter(toast => toast.type === 'warning')).toEqual([
            { type: 'warning', message: 'Der Testserver will diesen Schlüssel nicht (HTTP 401).', title: 'Eigener Testserver' }]);
        await expect.soft(page.locator('#toast-container .toast-warning .toast-message')).toHaveText('Der Testserver will diesen Schlüssel nicht (HTTP 401).');
        await expect.soft(page.locator('#openai_api .online_status_text').first()).toHaveText('Verbunden, aber ohne Testliste.');
    } finally {
        refusing.closeAllConnections();
        await new Promise(resolve => refusing.close(resolve));
    }
});

// ---- Agents and companion cards ----

const template = async name => JSON.parse(await fs.readFile(new URL(`../public/scripts/extensions/in-chat-agents/templates/${name}-companion.json`, import.meta.url), 'utf8'));

async function saveCard(account, name, id) {
    const source = await template(name);
    await account.post('/api/in-chat-agents/save', { ...source, id, sourceTemplateId: source.id, enabled: true,
        companion: { ...source.companion, trigger: 'manual', displayMode: 'card' } });
}

/** Opens the character's saved chat, whose only message is its greeting, and gives that reply the notes. */
async function openCards(account, results = {}, ids = Object.keys(results)) {
    const page = await openPage(account);
    await page.evaluate(async ({ avatar, results, ids }) => {
        const core = await import('/script.js');
        const { getAgentById } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        // The first start moves older companions to the panel.
        for (const id of ids) getAgentById(id).companion.displayMode = 'card';
        core.chat[0].extra = { ...core.chat[0].extra, inChatAgentCompanionResults: results };
        await core.printMessages();
        await window.SillyTavern.getContext().eventSource.emit('in_chat_agent_companion_results_updated', { messageIndex: 0 });
    }, { avatar: account.avatar, results, ids });
    return page;
}

/** Every text, title, spoken label and placeholder in a card, apart from what `own` says belongs to the user. */
const captionsIn = (card, own = '') => card.evaluate((root, own) => {
    const mine = element => Boolean(own && element.closest(own));
    const found = new Set();
    const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (!mine(walker.currentNode.parentElement)) found.add(walker.currentNode.textContent);
    for (const element of [root, ...root.querySelectorAll('*')]) {
        if (mine(element)) continue;
        for (const name of ['title', 'aria-label', 'placeholder', 'alt', 'aria-description']) if (element.hasAttribute(name)) found.add(element.getAttribute(name));
    }
    return [...found].map(text => text.replace(/\s+/g, ' ').trim()).filter(text => /\p{L}/u.test(text));
}, own);

const german = Object.values(captions).filter(value => !value.startsWith('Falle')).map(value => new RegExp(`^${value.split(/\$\{\d+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+?')}$`));
/** What is left when the test's own German and the given names are taken away. "Label: level" counts part by part. */
const notGerman = (texts, names = []) => texts.filter(text => !text.split(': ').every(part => names.some(name => name instanceof RegExp ? name.test(part) : name === part) || german.some(pattern => pattern.test(part)))
    && !german.some(pattern => pattern.test(text)));

test('the buttons of a companion card inside a chat message are German', async ({ app }) => {
    const account = await openGerman(app);
    await account.post('/api/in-chat-agents/save', { id: 'row-companion', name: 'Edit', enabled: true, execution: 'companion', category: 'companion',
        prompt: 'Keep a separate scene note.', companion: { displayMode: 'card', trigger: 'manual' } });
    const page = await openCards(account, { 'row-companion': { agentName: 'Edit', status: 'done', model: 'fixture/companion', content: 'The tide is low.' } });
    const card = page.locator('#chat .mes .ica--companion-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('The tide is low.');
    await expect.soft(card.locator('.ica--companion-status')).toHaveText('Testbereit');
    for (const [name, title, label = title] of [
        ['regenerate', 'Testnotiz neu schreiben'], ['fix', 'Testnotiz streng ausbessern', 'Testnotiz ausbessern'], ['edit', 'Testnotiz ändern'],
        ['copy', 'Testnotiz abschreiben'], ['delete', 'Testnotiz wegwerfen'],
    ]) {
        const button = card.locator(`.ica--companion-action[data-action="${name}"]`);
        await expect.soft(button).toHaveAttribute('title', title);
        await expect.soft(button).toHaveAttribute('aria-label', label);
    }
    await expect.soft(page.locator('#chat .ica--companion-notes')).toHaveAttribute('aria-label', 'Testnotizen');
});

test('a failed companion action says so in German', async ({ app }) => {
    const account = await openGerman(app);
    await saveCard(account, 'plot-compass', 'plot-card');
    const page = await openCards(account, { 'plot-card': { agentName: 'Plot Compass', status: 'done', model: 'fixture/companion', content: 'The tide is low.' } });
    await recordToasts(page);
    let refused = 0;
    await account.context.route('**/api/in-chat-agents/save', route => {
        refused += 1;
        return route.fulfill({ status: 500, json: {} });
    });
    const card = page.locator('#chat .mes .ica--companion-card');
    await card.locator('[data-role="plot-compass-objective"][data-plot-scope="chat"]').fill('Find the lost letter');
    await card.locator('[data-action="plot-compass-save"]').click();
    await expect.poll(async () => (await shownToasts(page)).filter(toast => toast.type === 'error')).not.toEqual([]);
    expect(refused).toBeGreaterThan(0);
    // The toast's own words, not what the page localiser may make of them later.
    expect.soft((await shownToasts(page)).filter(toast => toast.type === 'error').map(toast => toast.message)).toEqual(['Der Testagent Plot Compass wurde nicht gespeichert.']);
    await expect.soft(page.locator('#toast-container .toast-error .toast-message')).toHaveText('Der Testagent Plot Compass wurde nicht gespeichert.');
});

test('an agent rewrite that fails says so in German', async ({ app }) => {
    const account = await openGerman(app, { activeConnection: true, configureSettings(saved) {
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, promptTransformShowNotifications: true } };
    } });
    await account.post('/api/in-chat-agents/save', { id: 'rewriter', name: 'Edit', enabled: true, phase: 'post', prompt: 'Revise the reply.',
        postProcess: { enabled: false, promptTransformEnabled: true, promptTransformMode: 'rewrite', promptTransformShowNotifications: true } });
    const page = await openCards(account);
    await recordToasts(page);
    app.provider.mode.reply = null;
    app.provider.mode.fail = true;
    app.provider.mode.failStatus = 400;
    const calls = app.provider.calls.length;
    await page.evaluate(() => { void import('/scripts/extensions/in-chat-agents/agent-runner.js').then(runner => runner.runAgentOnMessage('rewriter', 0)); });
    const errors = async () => (await shownToasts(page)).filter(toast => toast.type === 'error');
    await expect.poll(errors, { timeout: 60000 }).not.toEqual([]);
    expect(app.provider.calls.length).toBeGreaterThan(calls);
    const [first] = await errors();
    expect(first.title).toBe('Edit');
    expect.soft(first.message).toMatch(/^Umschreiben mit (?:dem Hauptmodell|„.+“) ging schief(?:: .+|\.)$/);
});

for (const { name, label, own, names = [], sees } of [
    { name: 'plot-compass', label: 'Plot Compass', sees: '[data-role="plot-compass-objective"]', own: '.ica--companion-body' },
    // The ready-made tropes are English phrases the user picks and the model reads.
    { name: 'trope-guard', label: 'Trope Guard', sees: '[data-role="trope-guard-add"], .ica--trope-add-input', own: '.ica--trope-preset, .ica--companion-body' },
    { name: 'dice-roller', label: 'Dice Roller', sees: '.ica--companion-status', names: [/^d\d+$/] },
]) {
    test(`a ${label} card under a reply shows no English caption, title or spoken label`, async ({ app }) => {
        const account = await openGerman(app);
        await saveCard(account, name, 'card');
        const results = name === 'dice-roller' ? {} : { card: { agentName: label, status: 'done', model: 'fixture/companion', content: 'The tide is low.' } };
        const page = await openCards(account, results, ['card']);
        const card = page.locator('#chat .mes .ica--companion-card');
        await expect(card).toBeVisible();
        await expect(card.locator(sees).first()).toBeVisible();
        if (name === 'dice-roller') await expect(card.locator('button').nth(3)).toBeAttached();
        const texts = await captionsIn(card, own);
        expect(texts.length).toBeGreaterThan(5);
        expect.soft(notGerman(texts, [label, 'companion', 'fixture/companion', ...names])).toEqual([]);
    });
}

test('the companion dashboard says in German that one and that three companions run apart', async ({ app }) => {
    const account = await openGerman(app);
    for (const id of ['one', 'two', 'three']) {
        await account.post('/api/in-chat-agents/save', { id, name: `Note ${id}`, enabled: true, execution: 'companion', category: 'companion',
            prompt: 'Keep a separate scene note.', companion: { displayMode: 'card', trigger: 'manual' } });
    }
    const page = await openPage(account);
    await recordToasts(page);
    await page.evaluate(() => { void import('/scripts/extensions/in-chat-agents/companion/companion-dashboard.js').then(module => module.openCompanionDashboard()); });
    const dashboard = page.locator('.ica--cdash');
    await dashboard.locator('[data-action="mode-select"]').click();
    const choices = ['one', 'two', 'three'].map(id => dashboard.locator(`.ica--cdash-select-input[data-select-agent="${id}"]`));
    const last = async count => {
        await expect.poll(async () => (await shownToasts(page)).length).toBe(count);
        return (await shownToasts(page)).at(-1).message;
    };
    await choices[0].check();
    await dashboard.locator('[data-action="bulk-unbatch"]').click();
    expect.soft(await last(1)).toBe('1 Testbegleiter fragt für sich allein.');
    for (const choice of choices) await choice.check();
    await dashboard.locator('[data-action="bulk-batch"]').click();
    expect.soft(await last(2)).toBe('3 Testbegleiter teilen sich eine Anfrage.');
    await dashboard.locator('[data-action="bulk-unbatch"]').click();
    expect.soft(await last(3)).toBe('3 Testbegleiter fragen jeder für sich.');
});

// ---- Conversation ----

test('a Conversation says in German who writes and who can chime in, its message menu is German, and a pal called "Edit" keeps the name', async ({ app }) => {
    const account = await openGerman(app, { seedConversation: true, settings: { prose_polisher: true, editable_messages: true } });
    const pal = await createCharacter(account, 'Edit');
    const second = await createCharacter(account, 'Pip');
    const choosePals = pals => account.changeStore(store => {
        const slot = store.characters[account.threadKey];
        slot.settings.multi_char_names = pals.join(',');
        if (!slot.branches.main.messages.some(message => message.id === 'pal-reply')) {
            slot.branches.main.messages.push({ id: 'pal-reply', role: 'partner', name: 'Edit', mes: 'The harbour is quiet.', timestamp: 1700000001000, extra: { partner_avatar: pal } });
        }
    });
    await choosePals([pal]);
    const page = await openPage(account, {});
    const status = page.locator('#sb_conversation_header [data-sb-conversation-status]');
    await expect(status).toBeVisible();
    await expect.soft(status).toHaveText(/1 Testfreund kann mitreden\.?$/);

    const message = page.locator('.sb-conversation-message[data-message-id="pal-reply"]');
    await expect(message).toContainText('The harbour is quiet.');
    await expect.soft(message.locator('.sb-conversation-message-name')).toHaveText('Edit');
    const more = message.locator('.sb-conversation-more-actions');
    await expect.soft(more).toHaveAttribute('aria-label', 'Noch mehr Tests');
    await expect.soft(more).toHaveAttribute('title', 'Noch mehr Tests');
    for (const [name, title, label = title] of [
        ['edit-message', 'Testnachricht ändern', 'Umtexten'], ['polish-character-message', 'Testantwort umschreiben'], ['reply-message', 'Darauf antworten'],
        ['copy-message', 'Testnachricht abschreiben'], ['toggle-message-pin', 'Testnachricht anheften'], ['branch-from-message', 'Ab hier abzweigen'],
        ['speak-message', 'Vorlesen lassen'], ['regenerate-message', 'Testnachricht neu schreiben'], ['delete-message', 'Testnachricht wegwerfen'],
    ]) {
        const button = message.locator(`.sb-conversation-message-action[data-sb-conversation-action="${name}"]`);
        await expect(button).toHaveCount(1);
        await expect.soft(button).toHaveAttribute('title', title);
        await expect.soft(button).toHaveAttribute('aria-label', title);
        await expect.soft(button.locator('.sb-conversation-action-label')).toHaveText(label);
    }

    app.provider.mode.hold = MODEL;
    await send(page);
    await expect(status).toContainText('Durable Nova', { timeout: 30000 });
    await expect.soft(status).toHaveText('Durable Nova tippt im Test ...');
    await app.release();

    await page.close();
    await choosePals([pal, second]);
    const again = await openPage(account, {});
    await expect.soft(again.locator('#sb_conversation_header [data-sb-conversation-status]')).toHaveText(/2 Testfreunde können mitreden\.?$/);
});

test('the games of a Conversation carry their German names in the list, over the board and in the saved note', async ({ app }) => {
    const account = await openGerman(app, { seedConversation: true });
    const page = await openPage(account, {});
    const button = page.locator('.sb-conversation-quick-actions [data-sb-conversation-action="games"]');
    if (!await button.isVisible()) await page.locator('#sb_conversation_toggle_tools').click();
    await button.click();
    const panel = page.locator('#neconyan-conversation-games');
    await expect(panel).toBeVisible();
    for (const [id, name] of [['chess', 'Testkönigsspiel'], ['connect-four', 'Vier Teststeine'], ['minesweeper', 'Testminenfeld'], ['picross', 'Testrasterbild']]) {
        await expect.soft(panel.locator(`[data-game="${id}"] .neco-games-card-name`)).toHaveText(name);
    }
    await panel.locator('.neco-games-card[data-game="picross"]').click();
    await panel.locator('.neco-games-start').click();
    await expect(panel.locator('.neco-games-game-name')).toBeVisible();
    await expect.soft(panel.locator('.neco-games-game-name')).toHaveText('Testrasterbild');
    const notes = async () => (await account.branch()).messages.filter(message => message.extra?.conversation_mode_ooc).map(message => String(message.mes).trim());
    await expect.poll(notes).toEqual(['Testrasterbild hat im Test begonnen.']);
    await panel.locator('.neco-games-back').click();
    await expect.soft(panel.locator('.neco-games-resume-title')).toHaveText('Testrasterbild läuft im Test');
});

// ---- Bulk tags ----

test('the bulk tag dialog is German for characters and for groups', async ({ app }) => {
    const account = await openGerman(app);
    const members = [];
    for (const name of ['Kit', 'Mira']) members.push(await createCharacter(account, name));
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Group probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    for (const name of ['Harbour crew', 'Garden crew']) {
        await account.post('/api/groups/create', { name, members, activation_strategy: 1, disabled_members: [], roleplay: { account: stamp, operationKey: randomUUID() } });
    }
    const page = await openPage(account);
    const dialog = page.locator('#bulk_tag_popup');
    const openFor = (kind, count) => page.evaluate(async ({ kind, count }) => {
        const core = await import('/script.js');
        const { groups } = await import('/scripts/group-chats.js');
        const { CharacterContextMenu } = await import('/scripts/BulkEditOverlay.js');
        await core.getCharacters();
        CharacterContextMenu.tag((kind === 'groups' ? groups.map(group => String(group.id)) : core.characters.map((_, index) => index)).slice(0, count));
    }, { kind, count });
    for (const [kind, count, title, noun] of [
        ['characters', 1, 'Schildchen von 1 Testfigur', 'Testfiguren'], ['characters', 3, 'Schildchen von 3 Testfiguren', 'Testfiguren'],
        ['groups', 1, 'Schildchen von 1 Testgruppe', 'Testgruppen'], ['groups', 2, 'Schildchen von 2 Testgruppen', 'Testgruppen'],
    ]) {
        await openFor(kind, count);
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('#bulk_tags_avatars_block > *')).toHaveCount(count);
        await expect.soft(dialog.locator('h3')).toHaveText(title);
        await expect.soft(dialog.locator('.bulk_tags_desc')).toHaveText(`Gemeinsame Schildchen der ${noun}.`);
        await expect.soft(dialog.locator('#bulk_tag_popup_reset')).toHaveAttribute('title', `Alle Schildchen der ${noun} abreißen`);
        await expect.soft(dialog.locator('#bulk_tag_popup_remove_mutual')).toHaveAttribute('title', `Gemeinsame Schildchen der ${noun} abreißen`);
        await dialog.locator('#bulk_tag_popup_cancel').click();
        await expect(dialog).toHaveCount(0);
    }
});

// ---- Replies and device sync ----

test('a reply the provider may still have processed is reported in German, every sentence of it', async ({ app }) => {
    const account = await openGerman(app, { activeConnection: true });
    const page = await openCards(account);
    await recordToasts(page);
    let ended = 0;
    // The provider really hangs up, so the job really ends. Its saved error is then the one the server writes for an unknown outcome.
    await account.context.route(/\/api\/jobs\/[^/?]+$/, async route => {
        if (route.request().method() !== 'GET' || route.request().url().endsWith('/events')) return route.fallback();
        const response = await route.fetch();
        const body = await response.json();
        if (body?.job?.type !== 'media.roleplay-workflow' || !body.job.error) return route.fulfill({ response, json: body });
        ended += 1;
        Object.assign(body.job, { state: 'interrupted', stage: 'child-needs-recovery',
            error: { code: 'ROLEPLAY_WORKFLOW_CHILD', message: `${closedEarly} ${mayHaveProcessed}`, messageParts: [closedEarly, mayHaveProcessed] } });
        return route.fulfill({ response, json: body });
    });
    // Without the live preview the page learns the end from the saved job.
    await account.context.route(/\/api\/jobs\/[^/?]+\/preview(?:\?|$)/, route => route.fulfill({ status: 404, json: {} }));
    app.provider.mode.disconnect = true;
    await page.locator('#send_textarea').fill('Tell me about the harbour.');
    await startNativeReply(page);
    const errors = async () => (await shownToasts(page)).filter(toast => toast.type === 'error');
    await expect.poll(errors, { timeout: 60000 }).not.toEqual([]);
    expect(ended).toBeGreaterThan(0);
    expect.soft(await errors()).toEqual([{ type: 'error', title: 'Testantwort unterbrochen',
        message: 'Der Testanbieter legte zu früh auf. Vielleicht lief die Testanfrage trotzdem durch.' }]);

    // The same error when the text written so far is kept, and with the other reason.
    const kept = await page.evaluate(async ({ stepStopped, mayHaveProcessed }) => (await import('/scripts/roleplay-reply-notice.js'))
        .roleplayReplyNotice({ code: 'ROLEPLAY_WORKFLOW_CHILD', message: `${stepStopped} ${mayHaveProcessed}`, messageParts: [stepStopped, mayHaveProcessed] }, 'interrupted', { kept: true }),
    { stepStopped, mayHaveProcessed });
    expect.soft(kept.message).toBe('Ein Testschritt blieb stehen. Vielleicht lief die Testanfrage trotzdem durch. Der bisherige Testtext steht im Chat.');
});

test('an unexpected answer of the sync server is reported in German and says that syncing again is safe', async ({ app }) => {
    const account = await openGerman(app);
    // The sentence the server itself gives for such an answer, so an old wording cannot pass.
    let refusal = null;
    try { checkResponse({ status: 500 }, [200]); } catch (error) { refusal = error.message; }
    expect(refusal).toContain('unexpected response');
    const off = { enabled: false, configured: false };
    await account.context.route('**/api/device-sync/status', route => route.fulfill({ json: {
        categories: [], hasPassphrase: true, methods: { file: off, webdav: { enabled: true, configured: true }, gist: off, pairing: off }, grants: [],
        recoveryPending: false, lastResult: { ok: false, method: 'webdav', at: 1767323045000, error: refusal }, conflicts: [],
    } }));
    const page = await openPage(account);
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
    await page.locator('.sb-settings-tab-btn[data-tab="account-data"]').click();
    await page.locator('#nn-device-sync-drawer > .inline-drawer-header').click();
    const history = page.locator('#nn-device-sync .nn-sync-history p').first();
    await expect(history).toContainText('WebDAV');
    await expect.soft(history).toContainText('Der Testabgleich ist vielleicht nicht fertig. Gleiche ruhig noch einmal ab.');
});
