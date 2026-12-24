/* global document, globalThis */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { acknowledgeActiveSettings, test as base } from './neconyan-conversation-durable-fixture.js';

const root = fileURLToPath(new URL('../', import.meta.url));

const busy = 'The model service for ${0} is busy or rate limited, so Mewmory is pausing requests to it for ${1} instead of retrying straight away.';
const refusedForNow = 'The model for ${0} returned error code ${1}. Mewmory will wait ${2} before sending it another request.';
const missingKey = 'Add a ${0} API key in Context. Or turn off Web search in the + menu.';
const badFolder = 'The folder contains a name that cannot be saved.';
const pictureInvalid = 'The image provider returned an invalid picture.';

// Every caption these cases read, in words no real language file uses, so a failure is never just a missing translation.
const captions = {
    'Default': 'Standard',
    // Mewmory
    'Waiting for memory before replying…': 'Warte auf das Testgedächtnis …',
    'scoped.count.mewmory_waiting_one': 'Warte auf das Testgedächtnis … ${0} Testnachricht fehlt noch.',
    'scoped.count.mewmory_waiting_other': 'Warte auf das Testgedächtnis … ${0} Testnachrichten fehlen noch.',
    'scoped.count.mewmory_pause_seconds_one': '${0} Testsekunde',
    'scoped.count.mewmory_pause_seconds_other': '${0} Testsekunden',
    'scoped.count.mewmory_pause_minutes_one': '${0} Testminute',
    'scoped.count.mewmory_pause_minutes_other': '${0} Testminuten',
    'Facts and events': 'Testfakten',
    'Recall selector': 'Testauswahl',
    'Maximum response length, tokens': 'Längste Testantwort',
    '${0} must be between ${1} and ${2}.': '${0} muss im Test von ${1} bis ${2} gehen.',
    [busy]: 'Der Testdienst für ${0} ist voll, Pause: ${1}.',
    [refusedForNow]: 'Das Testmodell für ${0} meldet ${1}, Pause: ${2}.',
    'The fallback connection also failed.': 'Auch die Testreserve fiel aus.',
    'scoped.mewmory.settings_not_saved': 'Im Test nicht gesichert: ${0}',
    'Update memories as I chat': 'Beim Testen mitschreiben',
    'Your message is saved. Retry this reply when memory is ready, or reply now with extra original messages.': 'Die Testnachricht ist sicher.',
    'Off the record': 'Bleibt im Test unter uns',
    'Mewmory does not read this message': 'Das Testgedächtnis liest hier nicht mit',
    // Scratchpad
    'Not read: ${0}': 'Im Test nicht gelesen: ${0}',
    'The page is too large to read.': 'Die Testseite ist zu lang.',
    'Web search failed: ${0}': 'Testsuche ging schief: ${0}',
    'The search service returned HTTP ${0}.': 'Der Testsuchdienst meldet HTTP ${0}.',
    [missingKey]: 'Es fehlt der Testschlüssel für ${0}.',
    [pictureInvalid]: 'Das Testbild ist unbrauchbar.',
    '${0} of ${1} images were saved.': '${0} von ${1} Testbildern liegen bereit.',
    // Notebooks
    'New folder': 'Neuer Testordner',
    'Import': 'Testimport',
    [badFolder]: 'So darf ein Testordner nicht heißen.',
    'Encrypted archives are not supported.': 'Verschlüsselte Testarchive gehen nicht.',
    '${0} note(s) and ${1} file(s) are ready to import.': 'Bereit im Test: ${0} Notizen, ${1} Dateien.',
    'scoped.notebooks.left_hidden': 'im Test verborgen',
    'scoped.notebooks.left_nested_archive': 'Testarchiv im Archiv',
    'scoped.notebooks.left_unsupported_type': 'unbekannte Testart',
    'You': 'Du im Test',
    'scoped.notebooks.version_create': 'im Test angelegt',
    'scoped.notebooks.version_edit': 'im Test geändert',
    'scoped.notebooks.current_version': '${0}, im Test aktuell',
    'scoped.notebooks.scope_chat': 'Testchat: ${0}',
    // A trap: a note called "chat: Mira" must never be read as this caption. The code collects no such key, so germanWords adds it by hand.
    'chat: ${0}': 'Falle: ${0}',
    // Notebooks, captions set after the page was localised or where the localiser does not look.
    'Show notes at full width': 'Testzettel ganz breit',
    'Show notes beside the chat': 'Testzettel neben dem Chat',
    'Full screen': 'Testvollbild',
    'Exit full screen': 'Testvollbild verlassen',
    'Note text (Markdown)': 'Testzetteltext',
    'Show section': 'Testabschnitt zeigen',
    'Show ${0}': 'Teststück ${0} zeigen',
    'idea, magic': 'Testidee, Testzauber',
    'location, character...': 'Testgegend, Testgestalt...',
    'Assistant changes that failed: ${0}': 'Testfehlschläge: ${0}',
    'Note unavailable.': 'Testnotiz fehlt.',
    'Link unavailable.': 'Testadresse fehlt.',
    'Select card: ${0}': 'Testkarte wählen: ${0}',
    'Canvas history': 'Testverlauf',
    'Choose a saved version.': 'Testfassung wählen.',
    'Board': 'Testbrett',
    'Add connection': 'Testverbindung dazu',
    'Save canvas': 'Testbrett sichern',
    'Card ${0} (${1})': 'Testblatt ${0} (${1})',
    'scoped.notebooks.side_top': 'Testoben',
    'scoped.notebooks.side_right': 'Testrechts',
    'scoped.notebooks.side_bottom': 'Testunten',
    'scoped.notebooks.side_left': 'Testlinks',
    'scoped.notebooks.card_text': 'Testschrift',
    'scoped.notebooks.card_file': 'Testdatei',
    'scoped.notebooks.card_link': 'Testadresse',
    'scoped.notebooks.card_group': 'Testrahmen',
    'scoped.notebooks.sync_created': 'Testneu',
    'scoped.notebooks.sync_changed': 'Testanders',
    'scoped.notebooks.sync_deleted': 'Testweg',
    'Blank note': 'Testleer',
    'Character draft': 'Testentwurf',
    'Location': 'Testschauplatz',
    'Scene plan': 'Testszene',
    'Session journal': 'Testtagebuch',
};

const test = base.extend({
    // A language can only have a sentence that the catalogue builder finds in the code, so the dictionary offers no other one, except the trap.
    germanWords: [async ({}, use) => {
        const { stdout } = await promisify(execFile)(process.execPath, ['scripts/build-interface-locales.js', '--list'],
            { cwd: root, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
        const collected = new Set(JSON.parse(stdout));
        await use({ ...Object.fromEntries(Object.entries(captions).filter(([key]) => collected.has(key))), 'chat: ${0}': captions['chat: ${0}'] });
    }, { scope: 'worker' }],
});

test.beforeEach(() => test.setTimeout(120000));

/** Each case checks softly, so one case that fails does not hide the ones after it on the same page. */
const soft = expect.configure({ soft: true, timeout: 5000 });
const readAs = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function openGerman(app, germanWords, options = {}) {
    const account = await app.account({ seedConversation: false, ...options });
    await account.context.addInitScript(() => globalThis.localStorage.setItem('language', 'de-de'));
    await account.context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...germanWords } });
    });
    return account;
}

async function openPage(account) {
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    // Proof that the page localiser and the dictionary above are at work: an unmarked "Default" does become "Standard".
    await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.id = 'mewmory-notebooks-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#mewmory-notebooks-probe')).toHaveText('Standard');
    return page;
}

/** A saved chat with Mewmory on. */
async function saveMewmoryChat(account, name, messages) {
    const fields = { avatar_url: account.avatar, file_name: name };
    const vacant = await account.context.request.post('/api/chats/get', { headers: account.headers, data: { ...fields, allow_create: true } });
    expect(vacant.ok()).toBe(true);
    const vacancy = JSON.parse(vacant.headers()['x-neconyan-roleplay']);
    await account.post('/api/chats/save', { ...fields, chat: [{ chat_metadata: {} }, ...messages],
        roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: randomUUID() } });
    const locator = { avatar: account.avatar, chat: name, group: false };
    const inspection = await account.post('/api/mewmory/inspect', { locator });
    await account.post('/api/mewmory/enabled', { locator, enabled: true, revision: inspection.revision });
}

const openChat = (page, avatar, name) => page.evaluate(async ({ avatar, name }) => {
    const core = await import('/script.js');
    await core.getCharacters();
    await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    await core.openCharacterChat(name);
}, { avatar, name });

const generate = (page, options) => page.evaluate(options => { void import('/script.js').then(core => core.Generate('normal', options)); }, options);

test('a reply that waits for a busy memory model says so in German, made in the page and made on the server', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords, { activeConnection: true, configureSettings(saved) {
        saved.oai_settings.openai_max_context = 65536;
        saved.oai_settings.openai_max_tokens = 512;
    } });
    const config = (await account.post('/api/mewmory/config/get')).config;
    Object.assign(config, { autoUpdate: false, excludeHistory: true, historyMode: 'messages', recentMessages: 10,
        historyBatchMessages: 5, historyCatchUp: 'wait', writerTokenizer: 'cl100k_base' });
    Object.assign(config.roles.extractor, { enabled: true, endpoint: app.provider.url, model: 'memory-fixture', profileId: '' });
    await account.post('/api/mewmory/config/save', { config });
    await saveMewmoryChat(account, 'Testwarten', Array.from({ length: 15 }, (_, index) => ({ name: index % 2 ? 'User' : 'Nova',
        is_user: Boolean(index % 2), mes: `Harbour scene ${index}.`, send_date: `harbour-${index}` })));
    app.provider.mode.httpError = { status: 429, body: { error: { message: 'Slow down' } } };
    const page = await openPage(account);
    await openChat(page, account.avatar, 'Testwarten');
    await acknowledgeActiveSettings(page);

    // The first request gets the 429 answer; while the pause runs, Mewmory asks no more and says that the service is busy.
    const reason = '(?:Das Testmodell für Testfakten meldet 429|Der Testdienst für Testfakten ist voll), Pause: \\d+ (?:Testsekunden?|Testminuten?)\\.';
    const waitWindow = page.locator('dialog.popup[open]').filter({ has: page.locator('.popup-button-ok') });
    const windowReason = waitWindow.locator('p > span').first();

    let pending = 3;
    let startWork;
    const started = new Promise(resolve => { startWork = resolve; });
    await page.route('**/api/mewmory/prepare', async route => {
        const response = await route.fetch();
        const json = await response.json();
        await route.fulfill({ response, json: json.waiting && pending ? { ...json, pending } : json });
    });
    // The page only believes that the work began, so both counts can be read before the model refuses it.
    await page.route('**/api/mewmory/process', async route => {
        startWork(route.request().postDataJSON());
        await route.fulfill({ json: {} });
    });
    await page.locator('#send_textarea').fill('Question from the page.');
    await generate(page, { skipNativeRoleplay: true });
    const work = await started;
    const waiting = page.locator('.toast-info .toast-message').filter({ hasText: '…' });

    await test.step('Waiting for memory, three messages and one message', async () => {
        await soft(waiting).toHaveText('Warte auf das Testgedächtnis … 3 Testnachrichten fehlen noch.');
        pending = 1;
        await expect(waiting).toContainText('1', { timeout: 10000 });
        await soft(waiting).toHaveText('Warte auf das Testgedächtnis … 1 Testnachricht fehlt noch.');
    });

    await test.step('the window for a reply made in the page', async () => {
        await account.post('/api/mewmory/process', work);
        await expect(waitWindow).toBeVisible({ timeout: 20000 });
        await soft(windowReason).toHaveText(new RegExp(`^${reason}$`));
        await waitWindow.locator('.popup-button-cancel').click();
        await expect(waitWindow).toHaveCount(0);
    });

    await page.unrouteAll({ behavior: 'wait' });
    await page.evaluate(() => globalThis.toastr.remove());

    await page.locator('#send_textarea').fill('Question for the server.');
    const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.ok());
    await generate(page, { skipNativeRoleplay: false });
    await submitted;
    // The notice goes away by itself, so it is read first.
    const notice = page.locator('.toast-error .toast-message');
    await expect(notice).toBeVisible({ timeout: 30000 });

    await test.step('the notice for a reply made on the server', async () => {
        await soft(notice).toHaveText(new RegExp(`^${reason}$`), { timeout: 1500 });
    });

    await test.step('the window for a reply made on the server', async () => {
        await expect(waitWindow).toBeVisible();
        await soft(windowReason).toHaveText(new RegExp(`^${reason}$`));
    });
});

test('the Mewmory page words refusals and busy models in German, and so does the mark under a message', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    await saveMewmoryChat(account, 'Testhafen', [{ name: 'Nova', is_user: false, mes: 'Facts and events', send_date: 'harbour-1',
        extra: { mewmoryExclude: true } }]);
    const page = await openPage(account);
    await openChat(page, account.avatar, 'Testhafen');

    await test.step('"Off the record" under a chat message', async () => {
        const chip = page.locator('#chat .mes .mewmory-chip[data-mewmory-chip="off-record"]');
        await expect(chip).toBeVisible();
        await soft(chip).toHaveText('Bleibt im Test unter uns');
        await soft(chip).toHaveAttribute('title', 'Das Testgedächtnis liest hier nicht mit');
        await soft(page.locator('#chat .mes .mes_text')).toHaveText('Facts and events');
    });

    await page.evaluate(() => globalThis.NeconyanShell.openTab('left', 'mewmory'));
    const workspace = page.locator('#mewmory-workspace');
    const pause = 'The model service for Facts and events is busy or rate limited, so Mewmory is pausing requests to it for 30 seconds instead of retrying straight away.';
    let refusal = pause;
    await page.route('**/api/mewmory/ask', route => route.fulfill({ status: 502, json: { error: refusal } }));
    await workspace.locator('#mewmory-tab-story').click();
    const ask = async () => {
        await workspace.locator('#mewmory-ask input').fill('Who promised what?');
        const answered = page.waitForResponse('**/api/mewmory/ask');
        await workspace.locator('#mewmory-ask button[type="submit"]').click();
        await answered;
    };

    await test.step('a busy model with its role name', async () => {
        await ask();
        await soft(workspace.locator('#mewmory-ask .mewmory-error')).toHaveText('Der Testdienst für Testfakten ist voll, Pause: 30 Testsekunden.');
    });

    await test.step('a busy model whose fallback failed too', async () => {
        refusal = `${pause} The fallback connection also failed.`;
        await ask();
        await soft(workspace.locator('#mewmory-ask .mewmory-error'))
            .toHaveText('Der Testdienst für Testfakten ist voll, Pause: 30 Testsekunden. Auch die Testreserve fiel aus.');
    });

    await test.step('a refusal inside its frame', async () => {
        await page.route('**/api/mewmory/config/save', route => route.fulfill({ status: 400,
            json: { error: 'Recall selector: Maximum response length, tokens must be between 1 and 64000.' } }));
        await workspace.locator('#mewmory-tab-settings').click();
        await workspace.getByLabel('Beim Testen mitschreiben', { exact: true }).click();
        const status = workspace.locator('#mewmory-settings-status');
        await expect(status).toHaveAttribute('data-error', 'true');
        await soft(status).toHaveText('Im Test nicht gesichert: Testauswahl: Längste Testantwort muss im Test von 1 bis 64000 gehen.');
    });
});

test('Scratchpad words what a page, a search, a key or a picture lacks in German', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const source = { kind: 'general', key: 'general' };
    const change = { type: 'image', action: 'generate', target: 'image', prompt: 'A lighthouse at dusk.' };
    const { bucket } = await account.post('/api/scratchpad/session/import', { source, session: { assistant: 'miso', name: 'Harbour', messages: [
        { role: 'user', text: 'Read https://example.org/guide for me.' },
        { role: 'assistant', text: `Here is an idea.\n\n\`\`\`scratchpad-change\n${JSON.stringify(change)}\n\`\`\`` },
    ] } });
    const webSearch = (await account.post('/api/scratchpad/web-search')).webSearch;
    await account.post('/api/scratchpad/web-search/update', { expectedRevision: webSearch.revision ?? 0, webSearch: { ...webSearch, provider: 'brave' } });
    await account.post('/api/scratchpad/session/update', { source, sessionId: bucket.activeSessionId, changes: { settings: { webSearch: true } } });
    const page = await openPage(account);
    // What the server saves with a reply whose page, search and pictures failed.
    await page.route('**/api/scratchpad/bucket', async route => {
        const response = await route.fetch();
        const json = await response.json();
        const reply = json.bucket.sessions.find(session => session.id === bucket.activeSessionId).messages[1];
        Object.assign(reply, {
            webPages: [{ url: 'https://example.org/guide', title: 'The page is too large to read.', error: 'The page is too large to read.' }],
            webSearch: { provider: 'searxng', query: 'harbour guide', sources: [], error: 'The search service returned HTTP 503.' },
            images: { 0: { jobId: randomUUID(), state: 'cancelled', prompt: change.prompt, error: `${pictureInvalid} 2 of 4 images were saved.` } },
        });
        await route.fulfill({ response, json });
    });
    await page.locator('#neconyan-workspace-rail [data-neconyan-route="scratchpad"]').click();
    await page.locator('#scratchpad-tab-chat').click();
    const reply = page.locator('.scratchpad-message.is-assistant');
    await expect(reply).toBeVisible();

    await test.step('a linked page that is too large', async () => {
        await soft(reply.locator('.scratchpad-web-pages .scratchpad-web-error')).toHaveText('Im Test nicht gelesen: Die Testseite ist zu lang.');
        await soft(reply.locator('.scratchpad-web-pages a')).toHaveText('The page is too large to read.');
    });

    await test.step('a web search error', async () => {
        await soft(reply.locator('.scratchpad-web-sources:not(.scratchpad-web-pages) .scratchpad-web-error'))
            .toHaveText('Testsuche ging schief: Der Testsuchdienst meldet HTTP 503.');
    });

    await test.step('two of four pictures saved', async () => {
        await soft(reply.locator('.scratchpad-image-card .scratchpad-error').first()).toHaveText('Das Testbild ist unbrauchbar. 2 von 4 Testbildern liegen bereit.');
    });

    await test.step('a missing search key', async () => {
        await page.evaluate(() => globalThis.toastr.remove());
        await page.locator('.scratchpad-composer').fill('Find a harbour guide.');
        const answered = page.waitForResponse('**/api/scratchpad/send');
        await page.locator('.scratchpad-send').click();
        expect((await answered).status()).toBe(409);
        await soft(page.locator('.toast-error .toast-message')).toHaveText('Es fehlt der Testschlüssel für Brave Search.');
    });

    expect(app.provider.calls).toHaveLength(0);
});

test('Notebooks words refusals, left-out files and versions in German and keeps the name of a note', async ({ app, germanWords }) => {
    const account = await openGerman(app, germanWords);
    const notebookId = (await account.post('/api/notebooks/list')).notebooks[0].id;
    const note = await account.post('/api/notebooks/notes/create', { notebookId, title: 'chat: Mira', text: 'The ferry leaves at dawn.', operationId: 'fixture:create' });
    await account.post('/api/notebooks/notes/update', { notebookId, noteId: note.noteId, expectedRevision: note.revision, operationId: 'fixture:edit',
        reason: 'edit', changes: [{ type: 'append', markdown: 'Bring a lantern.' }] });
    await account.post('/api/notebooks/policies/update', { notebookId, patch: { notes: { [note.noteId]: {
        context: { mode: 'reference', scopes: [{ kind: 'chat', id: 'Mira 1' }], order: 0 } } } } });
    const page = await openPage(account);
    // Neconyan saves the colon of a note name as a dash, so the name with a colon is put into the server's answers.
    await page.route('**/api/notebooks/**', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replaceAll('"title":"chat- Mira"', '"title":"chat: Mira"') });
    });
    await page.locator('#neconyan-workspace-rail [data-neconyan-route="notes"]').click();
    const notes = page.locator('#neconyan-notes');
    await expect(notes).toBeVisible({ timeout: 30000 });
    const popup = page.locator('dialog.popup[open]');
    const refusal = page.locator('.toast-error .toast-message');

    await test.step('a refused folder', async () => {
        await notes.getByRole('button', { name: 'Neuer Testordner', exact: true }).click();
        await popup.locator('.popup-input').fill('.harbour');
        await popup.locator('.popup-button-ok').click();
        await soft(refusal).toHaveText('So darf ein Testordner nicht heißen.');
        await page.evaluate(() => globalThis.toastr.remove());
    });

    const importFile = async (name, buffer) => {
        const chooser = page.waitForEvent('filechooser');
        await notes.getByRole('button', { name: 'Testimport', exact: true }).click();
        await (await chooser).setFiles({ name, mimeType: 'application/zip', buffer });
    };

    await test.step('an encrypted ZIP', async () => {
        const locked = Buffer.from(zipSync({ 'Plan.md': strToU8('Secret.') }));
        // Bit 0 of the flags in the list of files says that an entry is encrypted.
        const entry = locked.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        locked.writeUInt16LE(locked.readUInt16LE(entry + 8) | 1, entry + 8);
        await importFile('locked.zip', locked);
        await soft(refusal).toHaveText('Verschlüsselte Testarchive gehen nicht.');
        await page.evaluate(() => globalThis.toastr.remove());
    });

    await test.step('an import preview with left-out files and their reasons', async () => {
        await importFile('harbour.zip', Buffer.from(zipSync({ 'Harbour/Plan.md': strToU8('# Plan'), 'Harbour/.hidden.md': strToU8('x'),
            'Harbour/old.zip': strToU8('PK'), 'Harbour/hidden.exe': strToU8('x') })));
        const preview = popup.locator('.notes-dialog');
        await expect(preview).toBeVisible();
        await soft(preview.locator('p').first()).toHaveText('Bereit im Test: 1 Notizen, 0 Dateien.');
        await soft(preview.locator('.notes-plain-list li')).toHaveText(['Harbour/.hidden.md (im Test verborgen)',
            'Harbour/old.zip (Testarchiv im Archiv)', 'Harbour/hidden.exe (unbekannte Testart)']);
        await popup.locator('.popup-button-cancel').click();
        await expect(popup).toHaveCount(0);
    });

    const link = notes.locator('.notes-note-link').filter({ hasText: 'chat: Mira' }).first();
    await link.click();
    await notes.locator('.notes-detail-tabs [data-tab="history"]').click();

    await test.step('two versions of a note with their reasons', async () => {
        const versions = notes.locator('.notes-history li > span');
        await expect(versions).toHaveCount(2);
        await soft(versions).toHaveText([new RegExp(`: ${readAs('Du im Test, im Test geändert, im Test aktuell')}$`),
            new RegExp(`: ${readAs('Du im Test, im Test angelegt')}$`)]);
    });

    await notes.locator('.notes-detail-tabs [data-tab="ai"]').click();

    await test.step('a note called "chat: Mira" beside the caption for a chat', async () => {
        await soft(notes.locator('.notes-scope-list label').last()).toHaveText('Testchat: Mira 1');
        await soft(link.locator('.notes-note-title')).toHaveText('chat: Mira');
    });
});

test('Notebooks words in German what is set late, inside the editor, on a canvas and in the template list', async ({ app, germanWords }) => {
    // Without the translations every soft check waits its full time before the next one runs.
    test.setTimeout(240000);
    const account = await openGerman(app, germanWords);
    const notebookId = (await account.post('/api/notebooks/list')).notebooks[0].id;
    const create = (title, text, key) => account.post('/api/notebooks/notes/create', { notebookId, title, text, operationId: `fixture:${key}` });
    await create('Tide table', 'The tide is low.', 'table');
    // A named heading and an empty one, both with text below, so both can be folded.
    await create('Harbour plan', 'Intro.\n\n## Plan\nTides.\n\n## \nNets.\n', 'plan');
    const card = (id, x, extra) => ({ id, x, y: 0, width: 240, height: 140, ...extra });
    const { canvasId } = await account.post('/api/notebooks/canvas/create', { notebookId, operationId: 'fixture:canvas', title: 'Planning canvas', document: { nodes: [
        card('a', 0, { type: 'text', text: 'Harbour card' }), card('b', 320, { type: 'file', file: 'Inbox/Tide table.md' }),
        card('c', 640, { type: 'file', file: 'Inbox/Ferry.md' }), card('d', 960, { type: 'link', url: 'not a web address' }),
        card('e', 1280, { type: 'group' }), card('f', 1600, { type: 'shape' })], edges: [] } });
    const page = await openPage(account);
    // Only the server's answers are made up; no sync client is run.
    await page.route('**/api/notebooks/obsidian/status', route => route.fulfill({ json: { status: 'success', adapter: { available: false } } }));
    await page.route('**/api/notebooks/obsidian/history', route => route.fulfill({ json: { status: 'success',
        history: ['created', 'changed', 'deleted'].map((kind, index) => ({ id: `oh_000000000000000${index}`, path: 'Inbox/Harbour plan.md', kind, at: '2026-12-24T07:28:00.000Z' })) } }));
    await page.locator('#neconyan-workspace-rail [data-neconyan-route="notes"]').click();
    const notes = page.locator('#neconyan-notes');
    await expect(notes).toBeVisible({ timeout: 30000 });
    const popup = page.locator('dialog.popup[open]');
    const link = notes.locator('.notes-note-link').filter({ hasText: 'Harbour plan' }).first();
    await link.click();
    const editor = notes.locator('.notes-source .cm-content');
    await expect(editor).toContainText('Intro.');

    await test.step('the layout button, both ways', async () => {
        const layout = notes.locator('.notes-layout-toggle');
        await soft(layout).toHaveAttribute('aria-label', 'Testzettel neben dem Chat');
        await layout.click();
        await soft(layout).toHaveAttribute('aria-label', 'Testzettel ganz breit');
        await layout.click();
    });

    await test.step('the full-screen button, both ways', async () => {
        const fullscreen = notes.locator('.notes-fullscreen');
        await fullscreen.click();
        await soft(fullscreen).toHaveAttribute('aria-label', 'Testvollbild verlassen');
        await fullscreen.click();
        await soft(fullscreen).toHaveAttribute('aria-label', 'Testvollbild');
    });

    await test.step('the editor and its folded sections', async () => {
        await soft(editor).toHaveAttribute('aria-label', 'Testzetteltext');
        await page.evaluate(async () => (await import('/scripts/notebooks/notes-app.js')).notesApp().sourceEditor.foldAll());
        const folded = notes.locator('.notes-source .notes-fold-placeholder');
        await soft(folded).toHaveText(['Testabschnitt zeigen', 'Testabschnitt zeigen']);
        await soft(folded.first()).toHaveAttribute('aria-label', 'Teststück Plan zeigen');
        await soft(folded.last()).toHaveAttribute('aria-label', 'Testabschnitt zeigen');
    });

    await test.step('the example words in the empty property fields', async () => {
        await notes.locator('.notes-detail-tabs [data-tab="properties"]').click();
        await soft(notes.locator('#notes-prop-tags')).toHaveAttribute('placeholder', 'Testidee, Testzauber');
        await soft(notes.locator('#notes-prop-type')).toHaveAttribute('placeholder', 'Testgegend, Testgestalt...');
    });

    await test.step('failed assistant changes in "Check notebook"', async () => {
        await notes.locator('.notes-notebook-tool:has(.fa-stethoscope)').click();
        await soft(popup.locator('.notes-plain-list li').filter({ hasText: /Testfehlschläge|changes that failed/ })).toHaveText('Testfehlschläge: 0');
        await popup.locator('.popup-button-cancel').click();
        await expect(popup).toHaveCount(0);
    });

    await test.step('the file history of Obsidian sync', async () => {
        await notes.locator('.notes-notebook-tool:has(.fa-arrows-rotate)').click();
        await soft(popup.locator('.notes-obsidian-history-row .notes-hint')).toHaveText([/^Testneu: /, /^Testanders: /, /^Testweg: /]);
        await popup.locator('.popup-button-ok').click();
        await expect(popup).toHaveCount(0);
    });

    await test.step('the templates: supplied names translated, a name the person gave as typed', async () => {
        await page.evaluate(async () => {
            const { NOTE_TEMPLATES } = await import('/scripts/notebooks/templates.js');
            const { saveTemplates } = await import('/scripts/notebooks/template-settings.js');
            const { getCurrentUserHandle } = await import('/scripts/user.js');
            saveTemplates([...NOTE_TEMPLATES.slice(1), { id: 'custom_harbour', label: 'Location', title: '', text: '' }], getCurrentUserHandle());
        });
        await notes.locator('.notes-create-row .notes-primary').click();
        await popup.locator('.notes-dialog button:has(.fa-pen-to-square)').click();
        const select = page.locator('dialog.popup[open] select.notes-template-select');
        await soft(select.locator('option')).toHaveText(['Testleer', 'Testentwurf', 'Testschauplatz', 'Testszene', 'Testtagebuch', 'Location']);
        await popup.filter({ has: page.locator('select.notes-template-select') }).locator('.popup-button-cancel').click();
        await expect(popup).toHaveCount(1);
        await popup.locator('.popup-button-cancel').click();
        await expect(popup).toHaveCount(0);
    });

    await notes.locator('.notes-canvas-open').click();
    const cards = notes.locator('[data-canvas-card]');
    await expect(cards).toHaveCount(6);

    await test.step('cards whose note or web address is missing, in the card list and on the board', async () => {
        await soft(notes.locator('[data-canvas-card="c"]').locator('.notes-canvas-card-select')).toHaveText('Testnotiz fehlt.');
        await soft(notes.locator('[data-canvas-card="d"] .notes-canvas-card-select')).toHaveText('Testadresse fehlt.');
        await notes.getByRole('button', { name: 'Testbrett', exact: true }).click();
        await soft(notes.locator('[data-canvas-node="c"] > title')).toHaveText('Testnotiz fehlt.');
        await soft(notes.locator('[data-canvas-node="d"] > title')).toHaveText('Testadresse fehlt.');
        await soft(notes.locator('[data-canvas-node="c"]')).toHaveAttribute('aria-label', 'Testkarte wählen: Testnotiz fehlt.');
    });

    await test.step('the canvas history before a version is chosen', async () => {
        await notes.getByRole('button', { name: 'Testverlauf', exact: true }).click();
        await soft(popup.locator('.notes-canvas-history-source')).toHaveText('Testfassung wählen.');
        await popup.locator('.popup-button-cancel').click();
        await expect(popup).toHaveCount(0);
    });

    await test.step('the window for a connection; the file keeps its own words', async () => {
        await notes.getByRole('button', { name: 'Testverbindung dazu', exact: true }).click();
        const selects = popup.locator('select');
        await soft(selects.nth(0).locator('option')).toHaveText(['Testblatt 1 (Testschrift)', 'Testblatt 2 (Testdatei)', 'Testblatt 3 (Testdatei)',
            'Testblatt 4 (Testadresse)', 'Testblatt 5 (Testrahmen)', 'Testblatt 6 (shape)']);
        for (const index of [2, 3]) await soft(selects.nth(index).locator('option')).toHaveText(['Testoben', 'Testrechts', 'Testunten', 'Testlinks']);
        await popup.locator('.popup-button-ok').click();
        await expect(popup).toHaveCount(0);
        const saved = page.waitForResponse('**/api/notebooks/canvas/update');
        await notes.getByRole('button', { name: 'Testbrett sichern', exact: true }).click();
        expect((await saved).ok()).toBe(true);
        const { canvas } = await account.post('/api/notebooks/canvas/read', { notebookId, canvasId });
        expect(canvas.document.edges).toEqual([expect.objectContaining({ fromSide: 'right', toSide: 'left' })]);
    });
});
