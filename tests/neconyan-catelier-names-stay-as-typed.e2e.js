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

async function openGerman(app, options = {}) {
    const account = await app.account(options);
    await account.context.addInitScript(() => globalThis.localStorage.setItem('language', 'de-de'));
    await account.context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...captions } });
    });
    return account;
}

async function openDraft(account, draft) {
    await account.post('/api/creator/save', { draft, expectedRevision: null });
    const page = await account.open({ workspace: false });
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
    const account = await openGerman(app);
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
