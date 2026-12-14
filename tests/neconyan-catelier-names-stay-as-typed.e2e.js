/* global globalThis */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { createCreatorDraft } from '../public/scripts/creator/model.js';
import { startCreatorConversion, mergeCreatorStep } from '../public/scripts/creator/conversion.js';
import { mergeCreatorQuestions } from '../public/scripts/creator/questions.js';

// History, Default, Characters and Settings are captions of the app, so a name like them shows when a name is translated by mistake.
const captions = {
    'Catelier could not get a reply.': 'Catelier hat keine Antwort bekommen.',
    'Check literal keys': 'Schlüssel wörtlich prüfen',
    'Check keys and bulk edit': 'Schlüssel prüfen und mehrere Einträge bearbeiten',
    'Check the model, address and API key in Connections, then try again.': 'Prüfe Modell, Adresse und API-Schlüssel unter Verbindungen.',
    'Convert dossier to card': 'Dossier in Karte umwandeln',
    'Dossier conversion': 'Dossier-Umwandlung',
    'Continue writing': 'Weiterschreiben',
    'Drafts': 'Entwürfe',
    'Linked book unavailable: ${0}. Its existing link is retained until you replace it.': 'Verknüpftes Buch nicht verfügbar: ${0}. Die Verknüpfung bleibt erhalten.',
    'Review ${0}': '${0} prüfen',
    'Revision notes (optional)': 'Notizen zur Überarbeitung (optional)',
    'Revision notes for this field': 'Notizen zur Überarbeitung dieses Feldes',
    'Sample conversation for key check': 'Beispielgespräch für die Prüfung',
    'Text contains a primary key': 'Der Text enthält einen Primärschlüssel',
    'The model returned no text. Check the connection and try again.': 'Das Modell hat keinen Text geliefert.',
    'Waiting for ${0}…': 'Warten auf ${0}…',
    '${0} Finished steps remain available. Use Continue writing to retry the unfinished step.': '${0} Fertige Schritte bleiben erhalten.',
    'scoped.creator.book_copy': 'Kopie: ${0}',
};

async function openGerman(app, options = {}, extra = {}) {
    const account = await app.account(options);
    await account.context.addInitScript(() => globalThis.localStorage.setItem('language', 'de-de'));
    await account.context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...captions, ...extra } });
    });
    return account;
}

async function openDraft(account, draft, prepare) {
    await account.post('/api/creator/save', { draft, expectedRevision: null });
    const page = await account.open({ workspace: false });
    await prepare?.(page);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    await page.waitForFunction(() => typeof globalThis.NeconyanShell?.openCreator === 'function');
    await page.evaluate(id => globalThis.NeconyanShell.openCreator({ draftId: id }), draft.id);
    return { page, creator: page.locator('#sb_character_creator_panel') };
}

test('Catelier shows names as typed in a translated interface', async ({ app }) => {
    test.setTimeout(180000);
    const account = await openGerman(app, { configureSettings(saved) {
        const { profiles } = saved.extension_settings.connectionManager;
        profiles.push({ ...profiles[0], id: 'broken', name: 'Default' });
    } });
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'History', description: 'A historian.', first_mes: 'Hello.' } });
    expect(created.ok()).toBe(true);
    const draft = createCreatorDraft({ id: 'typed-names', card: { data: { name: 'History' } } });
    draft.dossier = 'A historian of the harbour.';
    draft.writing = { connection: { profile: 'broken', stream: true } };
    draft.missingBooks = ['Settings'];
    draft.books = [{ id: 'typed-book', name: 'Default', mode: 'copy', original: null, revision: null, data: { entries: {
        0: { uid: 0, key: ['harbour'], keysecondary: [], comment: 'Characters', content: 'The harbour crew.', constant: false, selective: true, order: 100, position: 0, disable: false },
    } } }];
    const { page, creator } = await openDraft(account, draft);
    await expect.soft(creator.locator('.creator-draft-header h2')).toHaveText('History');

    await creator.locator('[data-creator-section="lore"]').click();
    const book = creator.locator('.creator-book');
    await expect.soft(book.locator('.creator-section-header h3').first()).toHaveText('Default');
    await expect.soft(book.locator('.creator-lore-entry > summary')).toHaveText('Characters');
    await expect.soft(creator.getByText('Verknüpftes Buch nicht verfügbar:')).toHaveText('Verknüpftes Buch nicht verfügbar: Settings. Die Verknüpfung bleibt erhalten.');
    await book.getByText('Schlüssel prüfen und mehrere Einträge bearbeiten', { exact: true }).click();
    await expect.soft(book.locator('.creator-choice-pill').first()).toHaveText('Characters');
    await book.getByLabel('Beispielgespräch für die Prüfung', { exact: true }).fill('We met at the harbour.');
    await book.getByRole('button', { name: 'Schlüssel wörtlich prüfen', exact: true }).click();
    await expect.soft(book.getByText('(harbour)')).toHaveText('Characters: Der Text enthält einen Primärschlüssel (harbour)');

    await creator.locator('[data-creator-review]').click();
    await expect.soft(creator.locator('.creator-review-item > summary').last()).toHaveText('Kopie: Default');

    let fail;
    const asked = new Promise(resolve => {
        void page.route('**/api/backends/chat-completions/generate', async route => {
            await new Promise(release => { fail = release; resolve(); });
            await route.fulfill({ status: 401, json: { error: { message: 'The key was rejected.' } } });
        });
    });
    await creator.locator('[data-creator-section="dossier"]').click();
    await creator.getByRole('button', { name: 'Dossier in Karte umwandeln', exact: true }).click();
    await asked;
    await expect.soft(creator.locator('[data-creator-live-status]')).toHaveText('Warten auf Default…');
    fail();
    await expect.soft(creator.locator('.creator-status[data-error="true"] > span')).toContainText('Default: The key was rejected.');

    await creator.getByRole('button', { name: 'Entwürfe', exact: true }).click();
    await expect.soft(creator.locator('.creator-library-item[data-creator-search="History"]')).toHaveText('History');
});

test('Catelier keeps the cursor in a translated field while the next step arrives', async ({ app }) => {
    test.setTimeout(180000);
    const account = await openGerman(app);
    const draft = createCreatorDraft({ id: 'typed-notes', card: { data: { name: 'Mira' } } });
    draft.dossier = 'Mira repairs boats.';
    draft.writing = { connection: { profile: 'durable' } };
    draft.proposals = [mergeCreatorStep(draft, startCreatorConversion(draft, ['description', 'personality', 'scenario']), JSON.stringify({ fields: { description: 'A patient shipwright.' } }))];
    const { page, creator } = await openDraft(account, draft);
    const held = [];
    await page.route('**/api/backends/chat-completions/generate', route => { held.push(route); });
    await creator.locator('[data-creator-section="dossier"]').click();
    await creator.getByRole('button', { name: 'Dossier-Umwandlung prüfen', exact: true }).click();
    const review = creator.locator('.creator-proposal');
    await review.getByRole('button', { name: 'Weiterschreiben', exact: true }).click();
    await expect.poll(() => held.length).toBe(1);

    // The field sits in a fold that the redraw first creates closed, and a field in a closed fold cannot take the focus.
    const description = review.locator('[data-field="description"]');
    await description.getByText('Notizen zur Überarbeitung (optional)', { exact: true }).click();
    const notes = description.getByLabel('Notizen zur Überarbeitung dieses Feldes', { exact: true });
    await notes.click();
    await page.keyboard.type('Make her stern.');
    for (let step = 0; step < 6; step++) await page.keyboard.press('ArrowLeft');
    const { requestedFields } = JSON.parse(held[0].request().postDataJSON().messages.findLast(message => message.role === 'user').content);
    const fields = Object.fromEntries(requestedFields.map(field => [field, 'Calm and exact.']));
    await held[0].fulfill({ json: { choices: [{ message: { role: 'assistant', content: JSON.stringify({ fields }) } }] } });
    await expect(review.locator('.creator-proposal-field')).toHaveCount(2);
    await expect(notes).toBeFocused();
    await page.keyboard.type('very ');
    await expect(notes).toHaveValue('Make her very stern.');
});

test('Catelier translates a whole failed writing request around the connection name', async ({ app }) => {
    test.setTimeout(180000);
    const account = await openGerman(app, { configureSettings(saved) {
        saved.extension_settings.connectionManager.profiles[0].name = 'Default';
    } });
    const draft = createCreatorDraft({ id: 'empty-reply', card: { data: { name: 'Mira' } } });
    draft.dossier = 'Mira repairs boats.';
    draft.writing = { connection: { profile: 'durable' } };
    const { creator } = await openDraft(account, draft);
    app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: '' } }] };
    await creator.locator('[data-creator-section="dossier"]').click();
    await creator.getByRole('button', { name: 'Dossier in Karte umwandeln', exact: true }).click();
    await expect(creator.locator('.creator-status[data-error="true"] > span')).toHaveText(
        'Catelier hat keine Antwort bekommen. Default: Das Modell hat keinen Text geliefert. Prüfe Modell, Adresse und API-Schlüssel unter Verbindungen. Fertige Schritte bleiben erhalten.',
        { timeout: 30000 });
});

test('Catelier shows a question of the model and a name in the Cast list as typed', async ({ app }) => {
    test.setTimeout(180000);
    const account = await openGerman(app, {}, { 'Link solo card': 'Link solo card' });
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'History', description: 'A historian.', first_mes: 'Hello.' } });
    expect(created.ok()).toBe(true);
    const draft = createCreatorDraft({ id: 'typed-question', card: { data: { name: 'Mira', extensions: { neconyan_cast: { version: 1, members: [{ name: 'Mira' }] } } } } });
    draft.dossier = 'Mira repairs boats.';
    draft.writing = { connection: { profile: 'durable' }, askQuestionsFirst: true };
    draft.proposals = [mergeCreatorQuestions(startCreatorConversion(draft, ['description']), JSON.stringify({ questions: ['History'] }))];
    const { creator } = await openDraft(account, draft);
    await creator.locator('[data-creator-section="dossier"]').click();
    await creator.getByRole('button', { name: 'Dossier-Umwandlung prüfen', exact: true }).click();
    await expect.soft(creator.locator('.creator-proposal').getByLabel('History', { exact: true })).toBeVisible();

    await creator.locator('[data-creator-section="identity"]').click();
    await creator.locator('.nn-cast-member .nn-cast-avatar').click();
    await creator.locator('.nn-cast-menu-item', { hasText: 'Link solo card' }).click();
    await expect.soft(creator.locator('.nn-cast-picker-option .nn-cast-picker-name', { hasText: /^History$/ })).toHaveCount(1);
});

// An agent named like a caption of the app: its name must stay as its owner wrote it.
const saveAgents = (...names) => page => page.evaluate(async list => {
    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
    for (const [name, category] of list) await store.saveAgent({ ...store.createDefaultAgent(), name, prompt: 'Tidy up the text.', enabled: false, ...(category ? { category } : {}) });
}, names);

test('Catelier translates the comparison legend and leaves the compared text as typed', async ({ app }) => {
    test.setTimeout(180000);
    const account = await openGerman(app, { activeConnection: true });
    const draft = createCreatorDraft({ id: 'diff-words', card: { data: { name: 'Mira', description: 'Mira repairs boats nets.' } } });
    draft.writing = { connection: { profile: 'durable' } };
    // The two texts differ by exactly the word "and", which is also a caption of the app.
    app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'Mira repairs boats and nets.' } }] };
    const { creator } = await openDraft(account, draft, saveAgents(['Tidy']));
    await creator.locator('[data-creator-section="agents"]').click();
    await creator.getByLabel('Tidy', { exact: true }).check();
    await creator.getByLabel('Beschreibung', { exact: true }).check();
    await creator.getByRole('button', { name: 'Ausgewählte Agenten ausführen', exact: true }).click();
    const comparison = creator.locator('.creator-proposal-diff');
    await expect(comparison.locator('summary')).toHaveText('Änderungen', { timeout: 60000 });
    await expect(comparison.locator('.creator-muted .ica-transform-diff-part--ins')).toHaveText('Hinzugefügt');
    await expect(comparison.locator('.creator-muted .ica-transform-diff-part--del')).toHaveText('Entfernt');
    await expect(comparison.locator('.ica-transform-diff .ica-transform-diff-part--ins')).toHaveText(/^\s*and\s*$/);
    await expect(comparison.locator('.ica-transform-diff')).toHaveText('Mira repairs boats and nets.');
});

test('Catelier shows the web search button and its key button in the interface language after a repaint', async ({ app }) => {
    test.setTimeout(180000);
    const account = await openGerman(app, { activeConnection: true });
    const off = createCreatorDraft({ id: 'web-off', card: { data: { name: 'Mira' } } });
    const on = createCreatorDraft({ id: 'web-on', card: { data: { name: 'Mira' } } });
    on.webSearch = true;
    await account.post('/api/creator/save', { draft: on, expectedRevision: null });
    const { page, creator } = await openDraft(account, off);
    const toggle = creator.locator('[data-creator-web-toggle]');
    // The first answer of the server repaints the button after the page localiser has seen it.
    const answered = page.waitForResponse(response => response.url().endsWith('/api/creator/web-search'));
    await creator.locator('[data-creator-section="helper"]').click();
    await answered;
    await expect(toggle).toContainText('Websuche');
    await expect(toggle).toHaveAttribute('title', 'Websuche einrichten');
    await expect(toggle).toHaveAttribute('aria-label', 'Websuche einrichten');
    // The key button of a custom search service comes from the Scratchpad list in English.
    await toggle.click();
    await creator.locator('#creator-web-search-provider').selectOption('custom');
    const key = creator.locator('.manage-api-keys[data-key="api_key_custom_search"]');
    await expect(key).toHaveText('Schlüssel für benutzerdefinierte Suche verwalten');
    // Switched on, the button says so in the same words; a new page asks the server again.
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    await page.waitForFunction(() => typeof globalThis.NeconyanShell?.openCreator === 'function');
    await page.evaluate(id => globalThis.NeconyanShell.openCreator({ draftId: id }), on.id);
    const answeredAgain = page.waitForResponse(response => response.url().endsWith('/api/creator/web-search'));
    await creator.locator('[data-creator-section="helper"]').click();
    await answeredAgain;
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle).toHaveAttribute('title', 'Die Websuche ist für diesen Entwurf eingeschaltet');
    await expect(toggle).toHaveAttribute('aria-label', 'Die Websuche ist für diesen Entwurf eingeschaltet');
    await expect(toggle).toContainText('Websuche');
});

test('Catelier names the Character name field and the agent categories in the interface language', async ({ app }) => {
    test.setTimeout(180000);
    const account = await openGerman(app, {}, { 'scoped.creator.agents_writing': 'Verfassen' });
    const draft = createCreatorDraft({ id: 'agent-page', card: { data: { name: 'Mira', nickname: 'Mi' } } });
    const agents = [['Tracker one', 'tracker'], ['Tracker two', 'tracker'], ['Tracker three', 'tracker'], ['Prose one', 'content'], ['Prose two', 'content'], ['Mine one', 'custom'], ['Mine two', 'custom']];
    const { creator } = await openDraft(account, draft, saveAgents(...agents));
    await creator.locator('[data-creator-section="agents"]').click();
    await expect(creator.getByLabel('Charaktername ({{char}})', { exact: true })).toBeAttached();
    await expect(creator.locator('.creator-postprocess-fields')).not.toContainText('nickname');
    const chips = creator.locator('.creator-cat-chip');
    // The agents of the app are in the list as well, so only the shape of each chip is fixed.
    await expect(chips.nth(0)).toHaveText(/^Alle \(\d+\)$/);
    await expect(chips.nth(1)).toHaveText('Ausgewählt (0)');
    await expect(chips.filter({ hasText: /^Tracker \(\d+\)$/ })).toHaveCount(1);
    // Plain "Writing" can mean "now writing", so the category has a caption of its own.
    await expect(chips.filter({ hasText: /^Verfassen \(\d+\)$/ })).toHaveCount(1);
    await expect(chips.filter({ hasText: /^(Writing|Schreiben|Trackers) / })).toHaveCount(0);
    await creator.getByLabel('Tracker one', { exact: true }).check();
    await expect(chips.nth(1)).toHaveText('Ausgewählt (1)');
});

async function runDeleteAgent(creator) {
    await creator.locator('[data-creator-section="agents"]').click();
    await creator.getByLabel('Delete', { exact: true }).check();
    for (const label of ['Charaktername ({{char}})', 'Erste Begrüßung', 'Haupt-Prompt', 'Alternative Begrüßung 1']) await creator.getByLabel(label, { exact: true }).check();
    await creator.getByRole('button', { name: 'Ausgewählte Agenten ausführen', exact: true }).click();
}

const stepNames = ['Charaktername ({{char}})', 'Erste Begrüßung', 'Haupt-Prompt', 'Alternative Begrüßung 1'];
const stepCard = () => ({ data: { name: 'Mira', nickname: 'Mi', first_mes: 'Hello.', system_prompt: 'Be Mira.', alternate_greetings: ['Hi.'] } });

test('Catelier shows an agent step as the agent name and the field in the interface language', async ({ app }) => {
    test.setTimeout(240000);
    const account = await openGerman(app, { activeConnection: true });
    const draft = createCreatorDraft({ id: 'agent-steps', card: stepCard() });
    draft.writing = { connection: { profile: 'durable' } };
    const { page, creator } = await openDraft(account, draft, saveAgents(['Delete']));
    const held = [];
    await page.route('**/api/backends/chat-completions/generate', route => { held.push(route); });
    const status = creator.locator('.creator-status > span');
    const reply = text => ({ json: { choices: [{ message: { role: 'assistant', content: text } }] } });
    await runDeleteAgent(creator);
    // The agent's name is its owner's; the field is named in German, not by its code.
    for (const index of [0, 1]) {
        await expect.poll(() => held.length).toBe(index + 1);
        await expect(status).toHaveText(`Schreibe ${index + 1} von 4: Delete: ${stepNames[index]}. Fertige Schritte werden zur Überprüfung gespeichert.`);
        await held[index].fulfill(reply('Done.'));
    }
    await expect.poll(() => held.length).toBe(3);
    await expect(status).toHaveText(`Schreibe 3 von 4: Delete: ${stepNames[2]}. Fertige Schritte werden zur Überprüfung gespeichert.`);
    await held[2].fulfill({ status: 504, json: { error: 'Timed out' } });
    const progress = creator.locator('.creator-proposal > .creator-muted').filter({ hasText: 'Als Nächstes' });
    await expect(progress).toHaveText(`2 von 4 Schritten geschrieben. Als Nächstes: Delete: ${stepNames[2]}.`);
    await creator.getByRole('button', { name: 'Weiterschreiben', exact: true }).click();
    await expect.poll(() => held.length).toBe(4);
    await held[3].fulfill(reply('Done.'));
    await expect.poll(() => held.length).toBe(5);
    await expect(status).toHaveText(`Schreibe 4 von 4: Delete: ${stepNames[3]}. Fertige Schritte werden zur Überprüfung gespeichert.`);
    await held[4].fulfill(reply('Done.'));
    // The notes are written when each step finishes and are kept as written.
    const notes = creator.locator('.creator-proposal');
    for (const name of stepNames) await expect(notes).toContainText(`Delete: ${name}: vom ausgewählten Agenten durchgesehen.`);
    await expect.poll(async () => {
        const saved = (await account.post('/api/creator/get', { id: draft.id })).draft;
        return saved?.proposals?.[0]?.plan?.steps?.map(step => step.label) ?? [];
    }, { timeout: 10000 }).toEqual(['Delete: nickname', 'Delete: first mes', 'Delete: system prompt', 'Delete: alternate greeting 1']);
});

test('Catelier shows the stage of a server request as the agent name and the field in the interface language', async ({ app }) => {
    test.setTimeout(240000);
    const account = await openGerman(app, { configureSettings(saved) { saved.power_user.reply_generation_location = 'server'; } }, { Catelier: 'Miautelier' });
    const draft = createCreatorDraft({ id: 'agent-stages', card: stepCard() });
    draft.writing = { connection: { profile: 'durable', stream: true } };
    app.provider.mode.streamReply = () => ({ first: 'Done', rest: '.' });
    const { creator } = await openDraft(account, draft, saveAgents(['Delete']));
    await runDeleteAgent(creator);
    for (const [index, name] of stepNames.entries()) {
        await expect.poll(() => app.provider.calls.length, { timeout: 60000 }).toBe(index + 1);
        await expect(creator.locator('[data-creator-live-status]')).toContainText(`Delete: ${name}`, { timeout: 30000 });
        await expect.poll(() => typeof app.provider.calls[index].finishStream).toBe('function');
        app.provider.calls[index].finishStream();
    }
    await expect(creator.locator('.creator-status')).toContainText('Der Server ist mit dem Schreiben fertig');
    await creator.getByRole('button', { name: 'Server-Anfragen', exact: true }).click();
    await expect(creator.locator('.creator-review-item h4').first()).toHaveText(/^Miautelier: /);
    await creator.getByRole('button', { name: 'Ergebnis abrufen', exact: true }).first().click();
    await expect(creator.locator('[data-creator-server-result] > p')).toHaveText(`Delete: ${stepNames[3]}`);
});
