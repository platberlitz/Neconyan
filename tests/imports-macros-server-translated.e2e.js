/* global document, globalThis, MutationObserver */
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { createCreatorDraft } from '../public/scripts/creator/model.js';
import { validateAndroidConfigEdit } from '../src/android-config-policy.js';
import { test as base } from './neconyan-conversation-durable-fixture.js';

const root = fileURLToPath(new URL('../', import.meta.url));

const onlyLibraries = 'Only the selected libraries were imported. Chats include group chats and attachments. Your other settings are kept.';
const othersImported = 'Other selected files were imported. Check the reasons above before retrying.';
const noThemes = 'Themes are not part of this import. Your current appearance is kept.';
const noSecrets = 'API keys and passwords are not imported.';
const spaceMacro = 'Returns one or more spaces. One space by default, more if the count argument is specified.';
const whitespaceFlag = 'Prevent automatic trimming of scoped content (legacy # syntax).';
const stashKept = 'Auto-stashed changes could not be restored: ${0}. Your changes remain in git stash.';
const androidPort = 'The Android launcher manages the port used by its WebView and readiness checks.';
const heapStop = 'Node reported an out-of-memory stop with the JavaScript heap at ${0} of a ${1} limit.';
const invalidName = 'Invalid syntax or variable name. Names start with a letter, use only letters, numbers, underscores or hyphens, and do not end with a hyphen. Use a valid macro name or syntax.';
const cssFailed = 'Custom CSS generation failed: ${0}. Any accepted job stays in Jobs and is never re-sent automatically.';
const blankStories = 'Blank stories come from a Neconyan backup, with their cast, ideas and own lorebook. Ones already here are kept.';
const startFailed = 'Neconyan could not load your workspace. Retry startup to reconnect. If the error returns, the server may need attention.';
const dataKept = 'Your saved data has not been cleared. Error details are available below.';
const fileChanged = 'This file changed after the report. Start a new scan to view it.';

// Every caption these cases read, in words no real language file uses, so a failure is never just a missing translation.
const captions = {
    'Default': 'Standard',
    // Buttons and a field the cases use
    'Clear cache only': 'Testspeicher leeren',
    'Update & Restart': 'Testlauf erneuern',
    'Save config': 'Testdatei sichern',
    'What would you like to work on?': 'Was steht im Test an?',
    'Ask for a proposal': 'Testvorschlag holen',
    // Import
    'Backup ZIP imported.': 'Das Testarchiv ist da.',
    'Selected libraries: ${0}.': 'Testregale: ${0}.',
    'Chats': 'Testchats',
    'Personas': 'Testmasken',
    'Character cards': 'Testkarten',
    'Lorebooks': 'Testbücher',
    'scoped.count.import_left_out_one': '${0} Testdatei blieb mit Absicht draußen:',
    'scoped.count.import_left_out_other': '${0} Testdateien blieben mit Absicht draußen:',
    'scoped.count.import_failed_one': '${0} Testdatei ging nicht hinein:',
    'scoped.count.import_failed_other': '${0} Testdateien gingen nicht hinein:',
    'scoped.count.import_failed_toast_one': '${0} Testdatei fehlt. Lies erst den Testbericht.',
    'scoped.count.import_failed_toast_other': '${0} Testdateien fehlen. Lies erst den Testbericht.',
    [onlyLibraries]: 'Nur die Testregale kamen herein.',
    [othersImported]: 'Der Rest der Testdateien ist da.',
    [noThemes]: 'Testfarben bleiben draußen.',
    [noSecrets]: 'Testschlüssel bleiben draußen.',
    'Download skipped-files report': 'Testliste holen',
    'Cannot read \'${0}\': ${1}': 'Im Test unlesbar: „${0}“. Grund: ${1}',
    'Line ${0} of the chat file is not valid JSON.': 'Zeile ${0} im Testchat ist kaputt.',
    // Macro help
    'Names & Participants': 'Testnamen',
    'Utilities': 'Testwerkzeuge',
    'Date & Time': 'Testzeiten',
    'Sort A-Z': 'Im Test ordnen',
    'Description': 'Testbeschreibung',
    'Arguments': 'Testangaben',
    [spaceMacro]: 'Setzt im Test ein Leerzeichen oder mehr.',
    'Number of spaces to insert.': 'So viele Testleerzeichen.',
    'scoped.macro_help.optional_default': '(im Test freiwillig, sonst: ${0})',
    'scoped.macro_help.flag_preserve_whitespace': 'Testlücken behalten',
    [whitespaceFlag]: 'Lässt die Testlücken stehen.',
    // The list for typed macros. "Set", "Add" and "Options" are buttons elsewhere, so their words must not show here.
    'Set': 'Testknopf Setzen',
    'Add': 'Testknopf Hinzu',
    'Options': 'Testknopf Optionen',
    'scoped.macro_help.op_set': 'Testwert festlegen',
    'scoped.macro_help.op_add': 'Testwert anhängen',
    'scoped.autocomplete.options': 'Testauswahl',
    'Creates a new local variable named "${0}".': 'Neu im Testchat: „${0}“.',
    'Creates a new global variable named "${0}".': 'Neu in allen Testchats: „${0}“.',
    'Access or modify the local variable "${0}".': 'Liest oder ändert im Testchat „${0}“.',
    'Access or modify the global variable "${0}".': 'Liest oder ändert in allen Testchats „${0}“.',
    'Not end with a hyphen': 'Im Test nicht mit Bindestrich enden',
    [invalidName]: 'So darf ein Testname nicht heißen.',
    'scoped.count.macro_nested_one': '(im Test ${0} Stufe weiter außen)',
    'scoped.count.macro_scope_nested_one': 'Dieser Testrahmen liegt ${0} Stufe weiter außen.',
    [blankStories]: 'Leere Testgeschichten kommen aus einem Testarchiv.',
    // Commands
    'Write a comment.': 'Schreibt eine Testnotiz.',
    'The role of the message sender': 'Die Testrolle des Absenders',
    'Role to set for the message sender (user, assistant, system)': 'Testrolle zum Einstellen',
    'Sets the Chat Completion ${0}. Gets the current value if no argument is provided.': 'Stellt im Test ${0} ein.',
    'verbosity': 'die Testausführlichkeit',
    'Unexpected text after "/${1}" at position ${0}': 'Nach /${1} steht an Stelle ${0} zu viel Testtext',
    'Unknown command at position ${0}: "/${1}"': 'Den Testbefehl /${1} an Stelle ${0} gibt es nicht.',
    'Unexpected end of unnamed argument at index ${0}.': 'Die Testangabe hört an Stelle ${0} zu früh auf.',
    'argument \'guard\' cannot be a closure for command /times': 'Bei /times nimmt guard im Test keinen Block.',
    'Without a right operand, leave the rule out or use \'not\'. Provided: ${0}': 'Im Test fehlt die rechte Seite. Angegeben: ${0}',
    'Unknown boolean comparison rule for type number. Accepted: gt, gte, lt, lte, eq, neq, in, nin. Provided: ${0}': 'Diese Testregel gibt es für Zahlen nicht: ${0}',
    'Give the name of the extension to enable.': 'Welche Testerweiterung soll an?',
    'scoped.command_help.alias': '(im Test auch: ${0})',
    // Server page
    'Cleared ${0} cached thumbnail file.': '${0} kleines Testbild ist weg.',
    'Cleared ${0} cached thumbnail files.': '${0} kleine Testbilder sind weg.',
    'Already up to date on ${0} tracking ${1}.': 'Der Test ist frisch: ${0} folgt ${1}.',
    [stashKept]: 'Die Teständerungen liegen noch im Vorrat: ${0}.',
    'Cannot use ${0} in the Android app.': 'Die Test-App erlaubt ${0} nicht.',
    [androidPort]: 'Den Testanschluss wählt der Starter.',
    // Catelier
    'Web search failed: ${0}': 'Testsuche ging schief: ${0}',
    'Web search failed: ${0}. Writing without it.': 'Testsuche ging schief: ${0} Weiter im Test ohne sie.',
    'The search service returned HTTP ${0}.': 'Der Testsuchdienst meldet HTTP ${0}.',
    // Crash reports
    'scoped.count.crash_server_reports_one': '${0} Testbericht vom Server',
    'scoped.count.crash_server_reports_other': '${0} Testberichte vom Server',
    [heapStop]: 'Node hielt im Test an: ${0} von ${1} belegt.',
    'Last known activity: ${0}.': 'Zuletzt im Test: ${0}.',
    'Roleplay': 'Testrollenspiel',
    'Conversation': 'Testgespräch',
    'Meower': 'Testmiauer',
    'Story Mode': 'Testgeschichte',
    'unknown': 'im Test unbekannt',
    // Custom CSS
    [cssFailed]: 'Kein Test-CSS: ${0}. Der Testauftrag bleibt liegen.',
    'The model returned an empty CSS response.': 'Das Testmodell schickte leeres CSS.',
    // The page that stands instead of an app that could not start
    'Neconyan could not finish loading': 'Der Teststart blieb stecken',
    [startFailed]: 'Der Testraum ging nicht auf.',
    'Retry startup': 'Teststart wiederholen',
    'Read report': 'Testbericht lesen',
    [dataKept]: 'Alle Testdaten sind noch da.',
    'Startup error details': 'Was beim Teststart geschah',
    // Sign-in
    'That password is not valid.': 'Dieses Testwort geht nicht.',
    // Clean-Up
    [fileChanged]: 'Die Testdatei ist nicht mehr dieselbe.',
};

const test = base.extend({
    // A language can only have a sentence that the catalogue builder finds in the code, so the dictionary offers no other one.
    germanWords: [async ({}, use) => {
        const { stdout } = await promisify(execFile)(process.execPath, ['scripts/build-interface-locales.js', '--list'],
            { cwd: root, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
        const collected = new Set(JSON.parse(stdout));
        await use(Object.fromEntries(Object.entries(captions).filter(([key]) => collected.has(key))));
    }, { scope: 'worker' }],
});

test.beforeEach(() => test.setTimeout(180000));

/** Each case checks softly, so one line that fails does not hide the ones after it on the same page. */
const soft = expect.configure({ soft: true, timeout: 5000 });

async function speakGerman(context, germanWords) {
    await context.addInitScript(() => globalThis.localStorage.setItem('language', 'de-de'));
    await context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...germanWords } });
    });
}

async function openGerman(app, germanWords, options = {}) {
    const account = await app.account({ seedConversation: false, ...options });
    await speakGerman(account.context, germanWords);
    return account;
}

async function openPage(account) {
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    // Proof that the page localiser and the dictionary above are at work: an unmarked "Default" does become "Standard".
    await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.id = 'imports-macros-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#imports-macros-probe')).toHaveText('Standard');
    return page;
}

/** The lines of a notice that breaks its text by itself. */
const lines = async locator => (await locator.innerText()).split('\n').map(line => line.trim()).filter(Boolean);

test('an import names one and three left-out files and a damaged chat in German, and keeps every file name', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const chat = 'chats/Durable Nova/It\'s \'Default\' - part 1.jsonl';
    // An import asks for a reload before the next one, so each has a page of its own.
    const bring = async (name, leftOut) => {
        const page = await openPage(account);
        page.on('dialog', dialog => dialog.accept());
        await page.evaluate(() => globalThis.NeconyanShell.openTab('right', 'settings'));
        await page.locator('.sb-settings-tab-btn[data-tab="account-data"]').click();
        if (!await page.locator('#sb-import-path-input').isVisible()) await page.locator('#SillyTavernImportSection .inline-drawer-toggle').first().click();
        const files = { 'user/files/healthy.txt': 'Healthy file', [chat]: '{"chat_metadata":{}}\n{"name":"Nova", broken', ...leftOut };
        const submitted = page.waitForResponse(response => response.url().endsWith('/api/operations/submit') && response.request().postDataJSON()?.kind === 'account-import');
        await page.locator('#sb-import-zip-input').setInputFiles({ name, mimeType: 'application/zip', buffer: Buffer.from(zipSync(
            Object.fromEntries(Object.entries(files).map(([file, text]) => [`default-user/${file}`, strToU8(text)])))) });
        await account.settled((await (await submitted).json()).job.id);
        const note = page.locator('#sb-import-card .sb-import-note');
        await expect(note.locator('button').first()).toBeVisible({ timeout: 60000 });
        await soft(page.locator('.toast-warning .toast-message')).toHaveText('1 Testdatei fehlt. Lies erst den Testbericht.');
        const shown = await lines(note);
        const saved = page.waitForEvent('download');
        await note.getByRole('button', { name: 'Testliste holen' }).click();
        const report = (await fs.readFile(await (await saved).path(), 'utf8')).split('\n');
        await page.close();
        return { shown, report };
    };
    const damaged = ['1 Testdatei ging nicht hinein:', `• Im Test unlesbar: „${chat}“. Grund: Zeile 2 im Testchat ist kaputt.`, 'Der Rest der Testdateien ist da.'];
    const opening = ['Das Testarchiv ist da.', 'Testregale: Testchats, Testmasken, Testkarten, Testbücher.'];

    await test.step('one file left out', async () => {
        const { shown, report } = await bring('one.zip', { 'themes/Default.json': '{}' });
        soft(shown.slice(0, 8)).toEqual([...opening, '1 Testdatei blieb mit Absicht draußen:', '• themes/Default.json: Testfarben bleiben draußen.',
            'Nur die Testregale kamen herein.', ...damaged]);
        // The file itself stays English.
        soft(report[1]).toBe('Files left out on purpose:');
    });

    await test.step('three files left out', async () => {
        const { shown } = await bring('three.zip', { 'themes/Default.json': '{}', 'themes/Chats.json': '{}', 'secrets.json': '{}' });
        soft(shown.slice(0, 10)).toEqual([...opening, '3 Testdateien blieben mit Absicht draußen:', '• themes/Default.json: Testfarben bleiben draußen.',
            '• themes/Chats.json: Testfarben bleiben draußen.', '• secrets.json: Testschlüssel bleiben draußen.', 'Nur die Testregale kamen herein.', ...damaged]);
    });
});

/** Opens the chat of the account's character, so that the message box is there. */
async function openChat(page, avatar) {
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
    await expect(page.locator('#send_textarea')).toBeVisible();
}

async function sendCommand(page, text) {
    await page.evaluate(() => globalThis.toastr.remove());
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
}

test('/help macros is German, and a person\'s own macro stays as typed', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords, { configureSettings(saved) {
        saved.power_user.experimental_macro_engine = true;
        // Its texts are captions of the app too, so a translation by mistake shows.
        saved.extension_settings.MacroEnhanced = { ...saved.extension_settings.MacroEnhanced, customMacros: [{ id: 'own', name: 'mytest', description: spaceMacro,
            template: 'Hello', args: [{ name: 'words', description: 'Number of spaces to insert.', optional: true, defaultValue: 'Default' }], enabled: true }] };
    } });
    const page = await openPage(account);
    await openChat(page, account.avatar);
    await sendCommand(page, '/help macros');
    const browser = page.locator('#chat .macroBrowser');
    await expect(browser).toBeVisible();
    const item = name => browser.locator(`.macro-item[data-macro-name="${name}"]`);

    await test.step('categories and the sort button', async () => {
        await soft(browser.locator('.macro-category-header[data-category="names"]')).toHaveText('Testnamen');
        await soft(browser.locator('.macro-category-header[data-category="utility"]')).toHaveText('Testwerkzeuge');
        await soft(browser.locator('.macro-category-header[data-category="time"]')).toHaveText('Testzeiten');
        await soft(browser.locator('.macro-sort-btn')).toHaveText('Im Test ordnen');
    });

    await test.step('a description and an optional argument', async () => {
        await soft(item('space').locator('.macro-desc-preview')).toHaveText('Setzt im Test ein Leerzeichen oder mehr.');
        await item('space').click();
        const details = browser.locator('.macro-details');
        await expect(details.locator('.macro-details-name')).toHaveText('{{space::[count]}}');
        await soft(details.locator('.macro-details-label').first()).toHaveText('Testbeschreibung');
        await soft(details.locator('.macro-details-text').first()).toHaveText('Setzt im Test ein Leerzeichen oder mehr.');
        await soft(details.locator('.macro-arg-optional')).toHaveText('(im Test freiwillig, sonst: 1)');
        await soft(details.locator('.macro-arg-desc')).toHaveText('— So viele Testleerzeichen.');
    });

    await test.step('a person\'s own macro', async () => {
        await soft(item('mytest').locator('.macro-desc-preview')).toHaveText(spaceMacro);
        await item('mytest').click();
        const details = browser.locator('.macro-details');
        await expect(details.locator('.macro-details-name')).toHaveText('{{mytest::[words]}}');
        await soft(details.locator('.macro-details-text').first()).toHaveText(spaceMacro);
        await soft(details.locator('.macro-arg-desc')).toHaveText('— Number of spaces to insert.');
        await soft(details.locator('.macro-arg-optional')).toHaveText('(im Test freiwillig, sonst: Default)');
    });
});

test('/help slash describes the commands in German and leaves their examples alone', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const page = await openPage(account);
    await openChat(page, account.avatar);
    await sendCommand(page, '/help slash');
    const browser = page.locator('#chat .slashCommandBrowser');
    await expect(browser).toBeVisible();
    const item = name => browser.locator('.item').filter({ has: page.locator('.name', { hasText: new RegExp(`^/?${name}$`) }) }).first();
    await soft(browser.locator('.helpContent', { hasText: 'Schreibt eine Testnotiz.' }).first()).toBeVisible();
    await soft(browser.locator('.helpContent', { hasText: 'Write a comment.' })).toHaveCount(0);
    await soft(item('message-role').locator('.returns')).toHaveText('Die Testrolle des Absenders');
    await item('message-role').click();
    const details = browser.locator('.autoComplete-detailsWrap');
    await soft(details.locator('.returns')).toHaveText('Die Testrolle des Absenders');
    await soft(details.locator('pre > code').last()).toHaveText('/message-role at=-2 assistant');
    await soft(details.locator('.argument-description', { hasText: 'Testrolle zum Einstellen' })).toHaveCount(1);
    await soft(item('verbosity').locator('.helpContent')).toHaveText('Stellt im Test die Testausführlichkeit ein.');
});

for (const [place, frame, drawn] of [
    ['before', '(im Test freiwillig) ${0}', ['(im Test freiwillig) ', '']],
    ['behind', '${0} (im Test freiwillig)', ['', ' (im Test freiwillig)']],
]) test(`/help slash draws the word for an optional argument ${place} its description`, async ({ app, germanWords }) => {
    const account = await openGerman(app, { ...germanWords, 'scoped.command_help.optional': frame });
    const page = await openPage(account);
    await openChat(page, account.avatar);
    await sendCommand(page, '/help slash');
    const browser = page.locator('#chat .slashCommandBrowser');
    await expect(browser).toBeVisible();
    const show = name => browser.locator('.item').filter({ has: page.locator('.name', { hasText: new RegExp(`^/?${name}$`) }) }).first().click();
    const details = browser.locator('.autoComplete-detailsWrap');
    /** What the style sheet draws before and behind an element. */
    const around = async locator => {
        await expect(locator).toHaveCount(1);
        return locator.evaluate(node => ['::before', '::after'].map(side => {
            const { content } = globalThis.getComputedStyle(node, side);
            return content.startsWith('"') ? JSON.parse(content) : '';
        }));
    };
    const description = name => details.locator('.argumentItem').filter({ has: page.locator('.argument-name', { hasText: new RegExp(`^${name}$`) }) }).locator('.argument-description');

    await show('if');
    soft(await around(description('right'))).toEqual(drawn);
    soft(await around(description('rule'))).toEqual(drawn);
    // An argument that must be given has no such word.
    soft(await around(description('left'))).toEqual(['', '']);

    await show('extension-exists');
    soft(await around(details.locator('.aliases'))).toEqual(['(im Test auch: ', ')']);
    await soft(details.locator('.aliases')).toHaveText('/extension-installed');
});

test('the import card explains blank stories in German', async ({ app, germanWords }) => {
    const page = await openPage(await openGerman(app, germanWords));
    await expect(page.locator('.sb-import-file-name', { hasText: 'Leere Testgeschichten kommen aus einem Testarchiv.' })).toHaveCount(1);
});

test('the page for an app that could not start is German', async ({ app, germanWords }) => {
    const page = await openPage(await openGerman(app, germanWords));
    await page.evaluate(() => globalThis.NeconyanBootGuard.showStartupFailure(new Error('test stop')));
    const failure = page.locator('#neconyan-startup-failure');
    await expect(failure).toBeVisible();
    await soft(failure.locator('h1')).toHaveText('Der Teststart blieb stecken');
    await soft(failure.locator('p').first()).toHaveText('Der Testraum ging nicht auf.');
    await soft(failure.locator('p').last()).toHaveText('Alle Testdaten sind noch da.');
    await soft(failure.locator('button')).toHaveText(['Teststart wiederholen', 'Testbericht lesen']);
    await soft(failure.locator('summary')).toHaveText('Was beim Teststart geschah');
    await soft(failure.locator('pre')).toContainText('test stop');
});

/** A text field that offers macros while you type, as the ones in the app do. */
async function openMacroField(page) {
    await page.evaluate(async () => {
        const { setGlobalVariable, setLocalVariable } = await import('/scripts/variables.js');
        setLocalVariable('mood', 'calm');
        setGlobalVariable('season', 'autumn');
        const field = document.createElement('textarea');
        field.id = 'macro-field-probe';
        field.dataset.macros = '';
        field.dataset.macrosAutocomplete = 'always';
        field.style.cssText = 'position: fixed; top: 40%; left: 30%; width: 300px; height: 60px; z-index: 99999;';
        document.body.append(field);
    });
    const field = page.locator('#macro-field-probe');
    return async text => {
        await field.fill('');
        await field.fill(text);
    };
}

const newMacroEngine = { configureSettings(saved) { saved.power_user.experimental_macro_engine = true; } };

/** Moves to an item of the open list with the arrow keys and shows its details. */
async function showDetails(page, item) {
    await expect(item).toBeVisible();
    await expect(async () => {
        if (!await item.evaluate(node => node.classList.contains('selected'))) await page.keyboard.press('ArrowDown');
        await expect(item).toHaveClass(/\bselected\b/, { timeout: 300 });
    }).toPass({ timeout: 20000 });
    const details = page.locator('.autoComplete-details:visible');
    if (!await details.count()) await page.locator('.nn-ac-details-toggle:visible').click();
    await expect(details).toBeVisible();
    return details;
}

test('the help for a typed macro flag names it in German', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords, newMacroEngine);
    const page = await openPage(account);
    const type = await openMacroField(page);
    await type('{{#');
    const flag = page.locator('li[data-option-type="flag"]').first();
    await expect(flag).toBeVisible();
    await soft(flag).toContainText('# Testlücken behalten');
    await soft(flag).toContainText('Lässt die Testlücken stehen.');
});

test('the help for a typed variable uses whole German sentences and no button words', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords, newMacroEngine);
    const page = await openPage(account);
    await openChat(page, account.avatar);
    const type = await openMacroField(page);

    await test.step('the operators = and +=', async () => {
        await type('{{.mood');
        const operators = page.locator('li[data-option-type="variable-operator"]');
        await expect(operators.first()).toBeVisible();
        const names = async () => (await operators.locator('.name').allInnerTexts()).map(name => name.replace(/\s+/g, ' ').trim());
        await soft.poll(names).toContain('= Testwert festlegen');
        await soft.poll(names).toContain('+= Testwert anhängen');
        soft((await names()).join()).not.toContain('Testknopf');
    });

    for (const [typed, name, sentence] of [
        ['{{.moo', 'mood', 'Liest oder ändert im Testchat „mood“.'],
        ['{{$seas', 'season', 'Liest oder ändert in allen Testchats „season“.'],
        ['{{.fresh', 'fresh', 'Neu im Testchat: „fresh“.'],
        ['{{$fresh', 'fresh', 'Neu in allen Testchats: „fresh“.'],
    ]) await test.step(`the sentence for ${typed}`, async () => {
        await type(typed);
        const details = await showDetails(page, page.locator('li[data-option-type="variable-name"]').filter({ hasText: name }).first());
        await soft(details).toContainText(sentence);
    });

    // The list never opens the details of a refused name and always has an entry to show, so these two are asked for directly.
    await test.step('the rules for a name', async () => {
        const rules = await page.evaluate(async () => {
            const { VariableNameAutoCompleteOption } = await import('/scripts/autocomplete/EnhancedMacroAutoCompleteOption.js');
            const holder = document.createElement('div');
            holder.append(new VariableNameAutoCompleteOption('my-', 'local', true, true).renderDetails());
            return holder.textContent;
        });
        soft(rules).toContain('• Im Test nicht mit Bindestrich enden');
    });
    await test.step('the line for a name that fits nothing', async () => {
        soft(await page.evaluate(async () => {
            const { getMacroAutoCompleteAt } = await import('/scripts/autocomplete/MacroAutoCompleteHelper.js');
            return (await getMacroAutoCompleteAt('{{.1a', 5)).makeNoMatchText();
        })).toBe('So darf ein Testname nicht heißen.');
    });
});

test('the help says in German how far out an open macro is, and names a list of choices', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords, newMacroEngine);
    const page = await openPage(account);
    await openChat(page, account.avatar);

    await test.step('one level further out', async () => {
        const type = await openMacroField(page);
        await type('{{space}}{{trim}}{{');
        const outer = page.locator('li.macro-ac-item').filter({ hasText: '{{/space}}' }).first();
        await soft(outer).toContainText('(im Test 1 Stufe weiter außen)');
        await soft(await showDetails(page, outer)).toContainText('Dieser Testrahmen liegt 1 Stufe weiter außen.');
    });

    await test.step('the title of a list of choices', async () => {
        await page.locator('#send_textarea').fill('/echo severity=');
        await expect(page.locator('li[data-option-type="enum"]').first()).toBeVisible();
        await soft(page.locator('.nn-ac-context:visible')).toHaveText('Testauswahl');
    });
});

test('the reworded lines read well in English', async ({ app }) => {
    const account = await app.account({ seedConversation: false, ...newMacroEngine });
    const page = await account.open({ workspace: false });
    await openChat(page, account.avatar);
    const type = await openMacroField(page);
    await type('{{space}}{{trim}}{{');
    const outer = page.locator('li.macro-ac-item').filter({ hasText: '{{/space}}' }).first();
    await soft(outer).toContainText('Optionally close {{space}} (1 level further out)');
    await soft(await showDetails(page, outer)).toContainText('This scope is 1 level further out than the innermost open one.');
    await sendCommand(page, '/:name leftover');
    await soft(page.locator('.toast-error .toast-message div').first()).toHaveText('Unexpected text after "/:" at position 7');
});

test('a wrong command is refused in German, also one that splits what follows it', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const page = await openPage(account);
    await openChat(page, account.avatar);
    const notice = page.locator('.toast-error .toast-message');

    await test.step('a command that does not exist', async () => {
        await sendCommand(page, '/nosuchcommand');
        await expect(notice).toBeVisible();
        await soft(notice.locator('div').first()).toHaveText('Den Testbefehl /nosuchcommand an Stelle 1 gibt es nicht.', { timeout: 2000 });
    });

    await test.step('an escaped pipe after a command that splits its arguments', async () => {
        await sendCommand(page, '/times \\| rest');
        await expect(notice).toBeVisible();
        await soft(notice.locator('div').first()).toHaveText(/^Die Testangabe hört an Stelle \d+ zu früh auf\.$/, { timeout: 2000 });
        await soft(notice.locator('pre')).toContainText('/times');
    });

    await test.step('text left over after a command', async () => {
        await sendCommand(page, '/:name leftover');
        await expect(notice).toBeVisible();
        await soft(notice.locator('div').first()).toHaveText('Nach /: steht an Stelle 7 zu viel Testtext', { timeout: 2000 });
    });

    for (const [name, command, text] of [
        ['a block as the guard of /times', '/times guard={: /echo x :} 2 {: /echo x :}', 'Bei /times nimmt guard im Test keinen Block.'],
        ['/if without a right side', '/if left=1 rule=gt {: /echo x :}', 'Im Test fehlt die rechte Seite. Angegeben: gt'],
        ['/if with two numbers and an unknown rule', '/if left=1 right=2 rule=bogus {: /echo x :}', 'Diese Testregel gibt es für Zahlen nicht: bogus'],
    ]) await test.step(name, async () => {
        await sendCommand(page, command);
        await expect(notice).toBeVisible();
        await soft(notice.locator('div').first()).toHaveText(text, { timeout: 2000 });
    });

    await test.step('/extension-enable without a name', async () => {
        await sendCommand(page, '/extension-enable');
        await soft(page.locator('.toast-warning .toast-message')).toHaveText('Welche Testerweiterung soll an?', { timeout: 2000 });
    });
});

async function openServerPage(page) {
    await page.evaluate(() => globalThis.NeconyanShell.openTab('right', 'server'));
    return page.locator('#sb-shell-panel-right-server');
}

test('the server page counts one and several cleared files in German', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const page = await openPage(account);
    const thumbnails = path.join(app.dataRoot, 'default-user', 'thumbnails');
    const panel = await openServerPage(page);
    const clear = panel.getByRole('button', { name: 'Testspeicher leeren', exact: true });
    await expect(clear).toBeEnabled({ timeout: 30000 });
    page.on('dialog', dialog => dialog.accept());
    for (const [count, text] of [[1, '1 kleines Testbild ist weg.'], [3, '3 kleine Testbilder sind weg.']]) {
        await test.step(`${count} cached`, async () => {
            await fs.rm(thumbnails, { recursive: true, force: true });
            await fs.mkdir(path.join(thumbnails, 'bg'), { recursive: true });
            for (let index = 0; index < count; index++) await fs.writeFile(path.join(thumbnails, 'bg', `picture-${index}.png`), 'cached');
            await page.evaluate(() => globalThis.toastr.remove());
            const cleared = page.waitForResponse('**/api/server-admin/thumbnails/clear-cache');
            await clear.click();
            expect((await (await cleared).json()).cleared.filesDeleted).toBe(count);
            await soft(page.locator('.toast-success .toast-message')).toHaveText(text);
            await soft(panel.locator('.sb-server-note').filter({ hasText: text })).toHaveText(text);
        });
    }
});

test('an update that installs nothing warns in German that set-aside changes are not back', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const page = await openPage(account);
    const repository = { supported: true, isRepo: true, branch: 'staging', trackingBranch: 'origin/staging', hasLocalChanges: true, autoStash: true,
        ahead: 0, behind: 1, canUpdate: true, changedFilesCount: 1, changedFiles: [{ path: 'package.json', index: ' ', workingDir: 'M' }], message: '' };
    await page.route('**/api/server-admin/branches', route => route.fulfill({ json: { currentBranch: 'staging', branches: ['staging'] } }));
    await page.route('**/api/server-admin/status', route => route.fulfill({ json: { runtime: 'Node.js', version: { pkgVersion: '1.3.0', gitRevision: 'abc123' }, repository } }));
    await page.route('**/api/server-admin/update', route => route.fulfill({ json: { updated: false, restarting: false, stashed: true,
        message: 'Already up to date on staging tracking origin/staging.', repository: { ...repository, behind: 0, canUpdate: false },
        stashPopWarning: 'Auto-stashed changes could not be restored: CONFLICT in package.json. Your changes remain in git stash.' } }));
    const panel = await openServerPage(page);
    const update = panel.getByRole('button', { name: 'Testlauf erneuern', exact: true });
    await expect(update).toBeEnabled({ timeout: 30000 });
    await update.click();
    const kept = 'Die Teständerungen liegen noch im Vorrat: CONFLICT in package.json.';
    await test.step('the notice', async () => {
        await expect(page.locator('.toast-info .toast-message')).toBeVisible();
        await soft(page.locator('.toast-info .toast-message')).toHaveText(kept, { timeout: 2000 });
    });
    const note = panel.locator('.sb-server-note').filter({ hasText: 'CONFLICT in package.json' }).first();
    await test.step('the line under the button', async () => {
        await expect(note).toBeVisible();
        await soft.poll(() => lines(note)).toEqual(['Der Test ist frisch: staging folgt origin/staging.', kept]);
    });
});

test('a setting that the Android app refuses is explained in German', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const page = await openPage(account);
    // The words come from the real policy of the Android app; only its phone is missing here.
    let refusal;
    try { validateAndroidConfigEdit({ port: 9999 }, { port: 8000, basicAuthUser: {} }); } catch (error) { refusal = error.message; }
    expect(refusal).toBe(`Cannot use port in the Android app. ${androidPort}`);
    await page.route('**/api/server-admin/config/save', route => route.fulfill({ status: 400, json: { error: refusal } }));
    const panel = await openServerPage(page);
    const editor = panel.getByRole('textbox', { name: 'config.yaml', exact: false });
    await expect(editor).not.toHaveValue('', { timeout: 30000 });
    await editor.fill('port: 9999\n');
    await page.evaluate(() => globalThis.toastr.remove());
    await panel.getByRole('button', { name: 'Testdatei sichern', exact: true }).click();
    const german = 'Die Test-App erlaubt port nicht. Den Testanschluss wählt der Starter.';
    await test.step('the notice', async () => {
        await expect(page.locator('.toast-error .toast-message')).toBeVisible();
        await soft(page.locator('.toast-error .toast-message')).toHaveText(german, { timeout: 2000 });
    });
    await test.step('the line under the editor', async () => {
        await soft(panel.locator('.sb-server-note[data-tone="danger"]')).toHaveText(german);
    });
});

test('Catelier says in German why its web search failed', async ({ app, germanWords }) => {
    const search = createServer((_request, response) => { response.writeHead(503).end(); });
    search.listen(0, '127.0.0.1');
    await once(search, 'listening');
    try {
        const account = await openGerman(app, germanWords, { activeConnection: true });
        const { webSearch } = await account.post('/api/scratchpad/web-search');
        await account.post('/api/scratchpad/web-search/update', { expectedRevision: webSearch.revision ?? 0,
            webSearch: { ...webSearch, provider: 'searxng', searxngUrl: `http://127.0.0.1:${search.address().port}` } });
        const draft = createCreatorDraft({ id: 'german-search', card: { data: { name: 'Mira' } } });
        draft.writing = { connection: { profile: 'durable' } };
        draft.webSearch = true;
        await account.post('/api/creator/save', { draft, expectedRevision: null });
        app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: /Nothing has been searched yet|Already searched:/.test(JSON.stringify(body.messages))
            ? '{"done": false, "queries": ["harbour customs"]}' : JSON.stringify({ fields: { description: 'Mira wears a grey coat.' }, questions: [], coverage: [] }) } }] });
        const page = await openPage(account);
        await page.waitForFunction(() => typeof globalThis.NeconyanShell?.openCreator === 'function');
        await page.evaluate(id => globalThis.NeconyanShell.openCreator({ draftId: id }), draft.id);
        const creator = page.locator('#sb_character_creator_panel');
        await creator.locator('[data-creator-section="helper"]').click();
        // The status line moves on by itself, so every text it had is kept.
        await page.evaluate(() => {
            globalThis.shownStatus = [];
            new MutationObserver(() => {
                for (const node of document.querySelectorAll('[data-creator-live-status]')) if (!globalThis.shownStatus.includes(node.textContent)) globalThis.shownStatus.push(node.textContent);
            }).observe(document.body, { childList: true, subtree: true, characterData: true });
        });
        await creator.getByLabel('Was steht im Test an?', { exact: true }).fill('What do customs officers wear?');
        await creator.getByRole('button', { name: 'Testvorschlag holen', exact: true }).click();
        const reason = creator.locator('.creator-web-error').first();
        await expect(reason).toBeVisible({ timeout: 60000 });
        await soft(reason).toHaveText('Testsuche ging schief: Der Testsuchdienst meldet HTTP 503.');
        await soft.poll(() => page.evaluate(() => globalThis.shownStatus)).toContain('Testsuche ging schief: Der Testsuchdienst meldet HTTP 503. Weiter im Test ohne sie.');
    } finally {
        await new Promise(resolve => search.close(resolve));
    }
});

test('the crash report window explains a server stop in German', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const MIB = 1024 * 1024;
    const reports = path.join(app.dataRoot, 'crash-reports');
    const save = async index => {
        await fs.mkdir(reports, { recursive: true });
        await fs.writeFile(path.join(reports, `crash-176000000000${index}-test.json`), JSON.stringify({ schema: 1, runtime: 'server', kind: 'server-out-of-memory',
            at: '2026-11-23T10:05:00.000Z', error: { message: 'Heap out of memory' }, child: { fatal: { outOfMemory: true, heap: { used: 1010 * MIB, limit: 1014 * MIB } } } }));
    };
    await save(1);
    const page = await openPage(account);
    await page.evaluate(async () => { await (await import('/scripts/extensions/neconyan-debugger/src/ui.js')).showCrashReports(); });
    const reader = page.locator('.neconyan-crash-report').last();
    await soft(reader.locator('[role="status"]').last()).toHaveText('1 Testbericht vom Server');
    await soft(reader.locator('p').filter({ hasText: '1014 MB' })).toHaveText('Node hielt im Test an: 1010 MB von 1014 MB belegt.');
});

test('the crash report window names the last mode in German, and as before in English', async ({ app, germanWords }) => {
    const words = { roleplay: 'Testrollenspiel', conversation: 'Testgespräch', meower: 'Testmiauer', story: 'Testgeschichte', unknown: 'im Test unbekannt' };
    const lastModes = page => page.evaluate(async modes => {
        const { openCrashReportReader } = await import('/scripts/crash-report-reader.js');
        const { localizeMessage, translate } = await import('/scripts/i18n.js');
        const reports = modes.map(mode => ({ id: mode, runtime: 'browser', kind: 'error', at: '2026-11-23T10:05:00.000Z', summary: 'Test',
            lastKnownActivity: { snapshot: { mode, view: 'chat', visibility: 'visible', uptimeMs: 1 } } }));
        const shown = {};
        for (const mode of modes) {
            let content;
            await openCrashReportReader({ browserReports: { reports }, selectedReportId: mode, popup: node => { content = node; }, localizeMessage, translate });
            shown[mode] = content.querySelector('p[data-i18n-ignore]').textContent;
        }
        return shown;
    }, Object.keys(words));
    const german = await openGerman(app, germanWords);
    const shown = await lastModes(await openPage(german));
    for (const [mode, word] of Object.entries(words)) soft(shown[mode], mode).toContain(`Zuletzt im Test: ${word}.`);
    const english = await app.account({ seedConversation: false });
    const plain = await lastModes(await english.open({ workspace: false }));
    for (const mode of Object.keys(words)) soft(plain[mode], mode).toContain(`Last known activity: ${mode}.`);
});

test('a failed custom CSS request translates its reason and ends it with one full stop', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords, { activeConnection: true });
    const page = await openPage(account);
    await page.route('**/api/operations/submit', async route => {
        if (route.request().postDataJSON()?.kind !== 'custom-css') return route.fallback();
        await route.fulfill({ status: 400, json: { error: 'The model returned an empty CSS response.' } });
    });
    await page.evaluate(() => document.getElementById('custom_css_ai_wand').click());
    const popup = page.locator('dialog.popup[open]').filter({ has: page.locator('#custom_css_ai_instruction') });
    await popup.locator('#custom_css_ai_instruction').fill('Rounder cards');
    await popup.locator('.popup-button-ok').click();
    const notice = page.locator('.toast-error .toast-message');
    await expect(notice).toBeVisible({ timeout: 30000 });
    await soft(notice).toHaveText('Kein Test-CSS: Das Testmodell schickte leeres CSS. Der Testauftrag bleibt liegen.');
});

test('a sign-in refused for its new password is German', async ({ app, browser, germanWords }) => {
    const account = await app.account({ seedConversation: false });
    await account.post('/api/users/create', { handle: 'mira', name: 'Mira', password: 'harbour-light' });
    const context = await browser.newContext({ baseURL: app.url, serviceWorkers: 'block' });
    try {
        await speakGerman(context, germanWords);
        const page = await context.newPage();
        await page.goto('/login');
        await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
        await page.locator('.userSelect').filter({ hasText: 'mira' }).click();
        // The refusals of a wrong password and a wrong code had a translation before; this one had none.
        await page.locator('#recoverPassword').click();
        await page.locator('#recoveryCode').fill('wrong');
        await page.locator('#newPassword').fill('harbour-night'.repeat(400));
        const refused = page.waitForResponse('**/api/users/recover-step2');
        await page.locator('#sendRecovery').click();
        expect((await refused).status()).toBe(400);
        await soft(page.locator('#errorMessage')).toHaveText('Dieses Testwort geht nicht.');
    } finally {
        await context.close();
    }
});

test('Clean-Up says in German that it cannot show a file, and shows no raw answer', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const loose = path.join(app.dataRoot, 'default-user', 'user', 'files', 'loose.txt');
    await fs.mkdir(path.dirname(loose), { recursive: true });
    await fs.writeFile(loose, 'Before the scan.');
    const page = await openPage(account);
    await page.evaluate(() => document.getElementById('data_maid_button').click());
    const dialog = page.locator('.dataMaidDialogContainer');
    await dialog.locator('.dataMaidStartButton').click();
    const item = dialog.locator('.dataMaidItem').filter({ hasText: 'loose.txt' });
    await expect(item).toBeAttached({ timeout: 60000 });
    await fs.writeFile(loose, 'After the scan, with other words.');
    const refused = page.waitForResponse(response => /\/file\/[^/]+$/.test(new URL(response.url()).pathname));
    await item.locator('.dataMaidItemView').evaluate(button => button.click());
    expect((await refused).ok()).toBe(false);
    await soft(page.locator('.toast-error .toast-message')).toHaveText('Die Testdatei ist nicht mehr dieselbe.');
    await soft(page.locator('.dataMaidTextView')).toHaveCount(0);
});
