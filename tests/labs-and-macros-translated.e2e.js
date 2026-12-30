/* global globalThis, document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// "Default" is a caption of the app, so a thing with that name shows when a name is translated by mistake.
// Every caption these cases read is here, so a failure is never just a missing translation.
const captions = {
    'Default': 'Standard',
    // Buttons the cases press
    'Delete': 'Löschen',
    'Press again to delete': 'Nochmal drücken zum Löschen',
    'Duplicate': 'Duplizieren',
    'Export with baselines': 'Mit Vergleichsläufen exportieren',
    'Compare': 'Vergleichen',
    'Edit': 'Bearbeiten',
    'Save test case': 'Testfall speichern',
    'Copy': 'Kopieren',
    'Paste': 'Einfügen',
    'Restore this version': 'Diese Version wiederherstellen',
    'Save': 'Speichern',
    // Saved Labs work
    'Saved server results': 'Gespeicherte Ergebnisse',
    'Scan saved lorebooks': 'Gespeicherte Lorebooks prüfen',
    'scoped.labs.state_completed': 'abgeschlossen',
    '${0} request failed with ${1}.': 'Anfrage an ${0} schlug fehl: ${1}.',
    // Prompting Lab
    'Untitled test case': 'Testfall ohne Namen',
    'The character': 'Die Figur',
    'As the test case is saved': 'Wie im Testfall gespeichert',
    'Deleted "${0}". Its saved runs went with it.': '„${0}“ und seine Läufe sind gelöscht.',
    'Duplicated "${0}".': '„${0}“ wurde dupliziert.',
    'scoped.prompting_lab.copied_from': 'kopiert von „${0}“',
    'scoped.prompting_lab.passed': '${0} bestanden',
    'scoped.prompting_lab.changed': '${0} geändert',
    'scoped.prompting_lab.failed': '${0} fehlgeschlagen',
    'scoped.prompting_lab.could_not_run': '${0} nicht ausführbar',
    'scoped.prompting_lab.sections_changed_many': '${0} Abschnitte geändert',
    'scoped.prompting_lab.sections_added_one': '1 Abschnitt hinzugefügt',
    'using ${0} more tokens': '${0} Tokens mehr',
    '"${0}" should appear in the prompt, but it does not.': '„${0}“ sollte im Prompt stehen, fehlt aber.',
    'This test case uses a character that is not installed any more (${0}). Choose a different character or reinstall that card.': 'Die Figur dieses Testfalls fehlt (${0}).',
    'One test case cannot run: ${0}': 'Ein Testfall kann nicht laufen: ${0}',
    'Check ${0}: ${1}': 'Prüfung ${0}: ${1}',
    'Choose which prompt section to check.': 'Wähle einen Abschnitt.',
    'This test case pins ${0} presets, but Neconyan is currently using ${1}.': 'Dieser Testfall braucht ${0}, aktiv ist ${1}.',
    'Chat Completion': 'Chat-Modus',
    'Text Completion': 'Text-Modus',
    'Imported \'${0}\' and its saved test definitions. Imported presets are available on the Presets tab.': '„${0}“ mit seinen Tests wurde importiert.',
    'Chat History': 'Chatverlauf',
    'Use ${0}': '${0} benutzen',
    'Move ${0} up': '${0} nach oben',
    'Move ${0} down': '${0} nach unten',
    'Copy ${0} for pasting into another preset draft': '${0} zum Einfügen kopieren',
    'Copied "${0}". Paste it into any preset draft, or into this one.': '„${0}“ ist kopiert.',
    'Paste "${0}", copied from ${1}': '„${0}“ aus ${1} einfügen',
    'This preset already has "${0}", which Neconyan fills in itself, so it was not pasted again.': '„${0}“ ist schon da.',
    'Nothing was exported.': 'Es wurde nichts exportiert.',
    'That file could not be imported: ${0}': 'Import nicht möglich: ${0}',
    // World Info Lab
    'Scan complete: 1 entry activated.': 'Prüfung fertig: 1 Eintrag aktiv.',
    'Scan complete: ${0} entries activated.': 'Prüfung fertig: ${0} Einträge aktiv.',
    'Scan failed. The previous completed result is still shown. Technical details: ${0}': 'Prüfung gescheitert, das letzte Ergebnis bleibt: ${0}',
    'The changes could not be completed. ${0}': 'Die Änderungen sind nicht fertig. ${0}',
    'Recover saved local changes': 'Gesicherte Änderungen holen',
    'Primary key "${0}" matched "${1}" as a whole word.': 'Hauptschlüssel „${0}“ passt als ganzes Wort auf „${1}“.',
    'scoped.world_info_lab.activations_many': '${0} Aktivierungen',
    'scoped.world_info_lab.detail_group': 'Gruppe',
    'scoped.world_info_lab.detail_primary': 'Hauptschlüssel',
    'Reason': 'Grund',
    'scoped.world_info_lab.reason_only_candidate': 'einziger Eintrag der Gruppe',
    // Macro Enhanced
    'Use {{${0}}}': '{{${0}}} benutzen',
    'Delete {{${0}}}?': '{{${0}}} löschen?',
    'Deleted {{${0}}}.': '{{${0}}} gelöscht.',
    'Remove unused': 'Unbenutzte entfernen',
    'Remove ${0} unused global variable?': '${0} unbenutzte globale Variable entfernen?',
    'Remove ${0} unused global variables?': '${0} unbenutzte globale Variablen entfernen?',
    '1 file could not be read and was skipped.': '1 Datei war nicht lesbar.',
    '${0} files could not be read and were skipped.': '${0} Dateien waren nicht lesbar.',
    'Could not check global variables: ${0}': 'Globale Variablen nicht geprüft: ${0}',
    'The server could not check global variables (${0}).': 'Der Server konnte sie nicht prüfen (${0}).',
    'Saved pronouns for ${0}.': 'Pronomen für ${0} gespeichert.',
    'Run cache audit': 'Cache prüfen',
    'Cache lifetime: five minutes.': 'Cache-Dauer: fünf Minuten.',
    'scoped.macro_enhanced.source_card': 'Figurenkarte',
    'scoped.macro_enhanced.returns_type': 'Rückgabe: ${0}',
    'Converts text to uppercase.': 'Schreibt alles in Großbuchstaben.',
    'The text to convert to uppercase.': 'Der Text, der groß werden soll.',
    'the uppercased text': 'der große Text',
    'User-defined macro (Macro Enhanced).': 'Eigenes Makro.',
    'Replaces every occurrence of a plain-text search string. Note: a literal "::" cannot appear in arguments.': 'Tauscht z. B. einen Namen überall aus. Hinweis: „::“ geht in Argumenten nicht.',
    'That matters because a condition written the way most people would write it is text, and text is not empty. {{if::{{.hp}} > 0}} hands {{if}} the words "0 > 0", which are not empty, so the block always runs. Nothing warns you. It simply behaves as though the test passed.': 'Eine Murmelfalle: {{if::{{.hp}} > 0}} gibt {{if}} nur Text, und der ist nie leer.',
    // Time Machine
    'scoped.time_machine.versions_one': '1 Version',
    'scoped.time_machine.versions_many': '${0} Versionen',
    '1 version saved': '1 Version gespeichert',
    '${0} versions saved': '${0} Versionen gespeichert',
    '${0}, saved ${1}. This version will be permanently deleted.': '${0}, gespeichert ${1}. Diese Version wird endgültig gelöscht.',
    '${0} restored; old snapshot cleanup needs attention.': '${0} ist wiederhergestellt; alte Stände ließen sich nicht aufräumen.',
    // Deep Swipe
    'Use <code>{{user}}</code> for the user name and <code>{{input}}</code> for the original message.': 'Mit <code>{{user}}</code> steht dein Name da, mit <code>{{input}}</code> die ursprüngliche Nachricht.',
};

const extensions = '/scripts/extensions/third-party';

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
        probe.id = 'labs-names-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#labs-names-probe')).toHaveText('Standard');
    return page;
}

const topDialog = page => page.locator('dialog.popup[open]').last();

// ---- Prompting Lab ----

let seeds = 0;
async function runLab(account, kind, body) {
    const saved = await account.post('/api/labs/submit', { key: `translated-${++seeds}`, kind, ...body });
    await account.settled(saved.job.id);
    return (await account.context.request.get(`/api/labs/records/${encodeURIComponent(saved.record.key)}`)).json();
}
const store = (account, method, value) => runLab(account, 'prompting.storage', { method, args: [value] });

async function saveSuiteCalledDefault(account, caseCount = 1) {
    const caseIds = Array.from({ length: caseCount }, (_, index) => `case-${index + 1}`);
    for (const id of caseIds) {
        await store(account, 'saveCase', { id, name: 'Default', pins: { characterAvatar: account.avatar, connectionProfileId: 'durable' }, userMessage: 'Hello.', assertions: [] });
    }
    await store(account, 'saveSuite', { id: 'suite', name: 'Default', caseIds });
}

async function openPromptingLab(account, tab) {
    const page = await openPage(account);
    await page.evaluate(async path => {
        await window.SillyTavern.getContext().getCharacters();
        const { mountRuntimeUi } = await import(`${path}/Neconyan-Prompting-Lab/src/ui/runtime.js`);
        mountRuntimeUi();
        document.getElementById('sbpl-menu-item').click();
    }, extensions);
    await page.locator(`#sbpl-tab-${tab}`).click();
    return page;
}

test('Prompting Lab leaves a test case and a preset draft called Default as they are, alone and in a sentence', async ({ app }) => {
    const account = await openGerman(app);
    await saveSuiteCalledDefault(account);
    await store(account, 'saveDraft', { id: 'draft', name: 'Default', apiId: 'openai', payload: { temperature: 0.4 }, source: { name: 'Default', fingerprint: '' } });
    const page = await openPromptingLab(account, 'cases');
    const tests = page.locator('.sbpl-cases-tab');
    await tests.getByRole('button', { name: 'Löschen', exact: true }).last().waitFor();
    await expect.soft(tests.locator('.sbpl-case-name')).toHaveText('Default');
    await expect.soft(tests.locator('select option[value="suite"]').first()).toHaveText('Default');
    await tests.locator('.sbpl-case-actions').getByRole('button', { name: 'Löschen', exact: true }).click();
    await tests.locator('.sbpl-case-actions').getByRole('button', { name: 'Nochmal drücken zum Löschen', exact: true }).click();
    await expect.soft(tests.locator('.sbpl-status').filter({ hasText: 'gelöscht' })).toHaveText('„Default“ und seine Läufe sind gelöscht.');

    await page.locator('#sbpl-tab-presets').click();
    const presets = page.locator('.sbpl-presets-tab');
    const draft = presets.locator('.sbpl-preset-item').filter({ has: page.getByRole('button', { name: 'Duplizieren', exact: true }) });
    await expect(draft).toHaveCount(1);
    await expect.soft(draft.locator('.sbpl-preset-name')).toHaveText('Default');
    await expect.soft(draft.locator('.sbpl-preset-meta')).toContainText('kopiert von „Default“');
    await draft.getByRole('button', { name: 'Duplizieren', exact: true }).click();
    await expect.soft(presets.locator('.sbpl-status').filter({ hasText: 'dupliziert' })).toHaveText('„Default“ wurde dupliziert.');
});

test('Prompting Lab translates a part that Neconyan fills in inside sentences and keeps a renamed part as typed', async ({ app }) => {
    const account = await openGerman(app);
    await store(account, 'saveDraft', { id: 'draft', name: 'Mine', apiId: 'openai', payload: {
        prompts: [
            { identifier: 'chatHistory', name: 'Chat History', system_prompt: true, marker: true },
            { identifier: 'main', name: 'Chat History', system_prompt: true, role: 'system', content: 'Hello.' },
        ],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'chatHistory', enabled: true }, { identifier: 'main', enabled: true }] }],
    } });
    const page = await openPromptingLab(account, 'presets');
    const presets = page.locator('.sbpl-presets-tab');
    await presets.locator('.sbpl-preset-item').getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    const rows = presets.locator('.sbpl-modules .sbpl-module-row');
    await expect(rows).toHaveCount(2);
    const paste = presets.getByRole('button', { name: 'Einfügen', exact: true });
    for (const [index, name] of ['Chatverlauf', 'Chat History'].entries()) {
        const row = rows.nth(index);
        await expect.soft(row.locator('.sbpl-module-name')).toHaveText(name);
        await expect.soft(row.locator('input[type="checkbox"]')).toHaveAttribute('aria-label', `${name} benutzen`);
        await expect.soft(row.locator('button').nth(0)).toHaveAttribute('title', `${name} nach oben`);
        await expect.soft(row.locator('button').nth(1)).toHaveAttribute('title', `${name} nach unten`);
        const copy = row.getByRole('button', { name: 'Kopieren', exact: true });
        await expect.soft(copy).toHaveAttribute('title', `${name} zum Einfügen kopieren`);
        await copy.click();
        await expect.soft(presets.locator('.sbpl-status').filter({ hasText: 'ist kopiert' })).toHaveText(`„${name}“ ist kopiert.`);
        await expect.soft(paste).toHaveAttribute('title', `„${name}“ aus "Mine" einfügen`);
        await paste.click();
        await expect.soft(presets.locator('.sbpl-status').filter({ hasText: 'schon da' })).toHaveText(`„${name}“ ist schon da.`);
    }
});

const missingCharacter = 'This test case uses a character that is not installed any more (Default). Choose a different character or reinstall that card.';

async function saveRuns(account) {
    const results = [
        { status: 'fail', caseName: '', assertionResults: [{ index: 0, type: 'text', pass: false, message: '"Default" should appear in the prompt, but it does not.' }] },
        { status: 'error', caseName: 'Default', error: { message: missingCharacter } },
        { status: 'changed', caseName: 'Default', variantLabel: 'As the test case is saved', diffVsBaseline: {
            summary: '5 sections changed, 1 section added, using 120 more tokens.', totalDelta: 120,
            changedSections: ['a', 'b', 'c', 'd', 'e'], addedSections: ['f'], removedSections: [], sectionOrderChanged: false, outboundChanged: true,
        } },
        ...Array.from({ length: 5 }, () => ({ status: 'pass', caseName: 'Default' })),
    ];
    await saveSuiteCalledDefault(account, results.length);
    for (const [index, result] of results.entries()) {
        await store(account, 'saveRun', { id: `run-${index + 1}`, suiteId: 'suite', suiteRunId: 'first', caseId: `case-${index + 1}`,
            startedAt: '2026-01-02T03:04:05.000Z', assertionResults: [], ...result });
    }
}

test('Prompting Lab shows a saved run in German: counts, a failed check, an error and an English summary', async ({ app }) => {
    const account = await openGerman(app);
    await saveRuns(account);
    const page = await openPromptingLab(account, 'run');
    const rows = page.locator('.sbpl-run-tab tbody tr');
    await expect(rows).toHaveCount(8);
    await expect.soft(page.locator('.sbpl-run-tab .sbpl-summary')).toHaveText('5 bestanden, 1 geändert, 1 fehlgeschlagen, 1 nicht ausführbar');
    const row = text => rows.filter({ hasText: text });
    await expect.soft(row('sollte im Prompt stehen')).toContainText('„Default“ sollte im Prompt stehen, fehlt aber.');
    await expect.soft(row('Testfall ohne Namen')).toHaveCount(1);
    await expect.soft(row('Die Figur dieses Testfalls').locator('td').last()).toHaveText('Die Figur dieses Testfalls fehlt (Default).');
    await expect.soft(row('Tokens mehr').locator('td').last()).toHaveText('5 Abschnitte geändert, 1 Abschnitt hinzugefügt, 120 Tokens mehr.');
    await expect.soft(row('Tokens mehr').locator('td').first()).toHaveText('Default');
});

test('Prompting Lab says "As the test case is saved" and "The character" in German', async ({ app }) => {
    const account = await openGerman(app);
    await saveRuns(account);
    const page = await openPromptingLab(account, 'diff');
    const diff = page.locator('.sbpl-diff-tab');
    await diff.locator('select').filter({ has: page.locator('option[value="case-3"]') }).selectOption('case-3');
    await expect.soft(diff.locator('option[value="run-3"]').first()).toContainText('Wie im Testfall gespeichert · ');
    await page.evaluate(async path => {
        const { renderScenePreview } = await import(`${path}/Neconyan-Prompting-Lab/src/ui/scene-preview.js`);
        const host = document.createElement('div');
        host.id = 'scene-preview-probe';
        document.body.append(host);
        renderScenePreview(host, { lines: [{ from: 'character', text: 'The character' }] });
    }, extensions);
    await expect.soft(page.locator('#scene-preview-probe .sbpl-preview-who')).toHaveText('Die Figur');
    await expect.soft(page.locator('#scene-preview-probe .sbpl-preview-text')).toHaveText('The character');
});

/** The server's check finds nothing wrong; its answer is changed to one test case that cannot run. */
async function answerPreflightBlocked(account, reason) {
    await account.context.route(/\/api\/labs\/records\/[^/?]+$/, async route => {
        const response = await route.fetch();
        const record = await response.json();
        if (record.kind === 'prompting.preflight' && record.result) {
            Object.assign(record.result, { runnable: [], blocked: [{ caseId: 'case-1', caseName: 'Default', reason }] });
        }
        await route.fulfill({ response, json: record });
    });
}

test('Prompting Lab names a missing character called Default in a German warning', async ({ app }) => {
    const account = await openGerman(app);
    await saveSuiteCalledDefault(account);
    await answerPreflightBlocked(account, missingCharacter);
    const page = await openPromptingLab(account, 'run');
    await expect(page.locator('.sbpl-run-tab .sbpl-warning-text').first()).toHaveText('Ein Testfall kann nicht laufen: Die Figur dieses Testfalls fehlt (Default).');
});

test('Prompting Lab lists the problems of a test case in German and keeps a typed search pattern', async ({ app }) => {
    const account = await openGerman(app);
    await store(account, 'saveCase', { id: 'case-1', name: 'Default', pins: { characterAvatar: account.avatar }, userMessage: 'Hello.', assertions: [
        { type: 'token-ceiling', scope: 'total', max: 500 },
        { type: 'section-present', section: '' },
        { type: 'content-match', scope: 'final', mode: 'regex', value: '[Default' },
    ] });
    await store(account, 'saveSuite', { id: 'suite', name: 'Default', caseIds: ['case-1'] });
    const page = await openPromptingLab(account, 'cases');
    const tests = page.locator('.sbpl-cases-tab');
    await tests.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    await tests.getByRole('button', { name: 'Testfall speichern', exact: true }).click();
    const problems = tests.locator('.sbpl-problems li');
    await expect(problems).toHaveCount(2);
    await expect.soft(problems.first()).toHaveText('Prüfung 2: Wähle einen Abschnitt.');
    await expect.soft(problems.last()).toHaveText(/^Prüfung 3: .*\/\[Default\//);
});

test('Prompting Lab says in German, with both modes, why a test case cannot run in this mode', async ({ app }) => {
    const reason = 'This test case pins Text Completion presets, but Neconyan is currently using Chat Completion.';
    const german = 'Dieser Testfall braucht Text-Modus, aktiv ist Chat-Modus.';
    const account = await openGerman(app);
    await saveSuiteCalledDefault(account);
    await answerPreflightBlocked(account, reason);
    const lastCell = page => page.locator('.sbpl-run-tab tbody tr td:last-child');
    const queued = await openPromptingLab(account, 'run');
    await expect(lastCell(queued)).toHaveCount(1);
    await expect.soft(lastCell(queued)).toHaveText(german);
    await queued.close();
    // A saved run takes the place of the queue.
    await store(account, 'saveRun', { id: 'run-1', suiteId: 'suite', suiteRunId: 'first', caseId: 'case-1', caseName: 'Default',
        startedAt: '2026-01-02T03:04:05.000Z', assertionResults: [], status: 'error', error: { message: reason } });
    const saved = await openPromptingLab(account, 'run');
    await expect(saved.locator('.sbpl-run-tab .sbpl-chip-error')).toBeVisible();
    await expect.soft(lastCell(saved)).toHaveText(german);
});

test('Prompting Lab message line shows an import of Default, then a plain sentence, then a failure, all German', async ({ app }) => {
    const account = await openGerman(app);
    await saveSuiteCalledDefault(account);
    const exported = await runLab(account, 'prompting.transfer', { operation: 'export', suiteId: 'suite', includeBaselines: false, includePresets: false, includeConnection: false });
    const page = await openPromptingLab(account, 'settings');
    page.on('dialog', dialog => dialog.dismiss());
    const settings = page.locator('.sbpl-settings-tab');
    const line = settings.locator('.sbpl-status');
    const importSuite = () => settings.locator('input[type="file"]').setInputFiles({ name: 'suite.json', mimeType: 'application/json', buffer: Buffer.from(exported.result.text) });
    await importSuite();
    await expect(line).toContainText('importiert', { timeout: 60000 });
    await expect.soft(line).toHaveText('„Default“ mit seinen Tests wurde importiert.');
    await settings.getByRole('button', { name: 'Mit Vergleichsläufen exportieren', exact: true }).click();
    await expect.soft(line).toHaveText('Es wurde nichts exportiert.');
    await page.route('**/api/labs/submit', route => route.fulfill({ status: 503, contentType: 'text/plain', body: 'unavailable' }));
    await importSuite();
    await expect.soft(line).toHaveText('Import nicht möglich: Anfrage an Labs schlug fehl: 503.');
});

// ---- World Info Lab ----

test('World Info Lab shows scans, their Trace, a saved result and a failure in German around an entry called Default', async ({ app }) => {
    const account = await openGerman(app, saved => {
        saved.world_info_settings = { ...saved.world_info_settings, world_info: { globalSelect: ['Garden'] } };
    });
    const entry = (uid, key, comment, extra = {}) => ({ uid, key: [key], keysecondary: [], content: `${comment} text`, comment, order: 100, position: 0, disable: false, probability: 100, useProbability: true, matchWholeWords: true, ...extra });
    await account.post('/api/worldinfo/edit', { name: 'Garden', data: { entries: {
        0: entry(0, 'Default', 'Default', { group: 'Default' }),
        ...Object.fromEntries([1, 2, 3, 4].map(uid => [uid, entry(uid, 'rose', `Rose ${uid}`)])),
    } } });
    const page = await openPage(account);
    await page.evaluate(async path => {
        const { mountRuntimeUi } = await import(`${path}/Neconyan-WorldInfo-Lab/src/ui/runtime.js`);
        mountRuntimeUi();
        document.getElementById('sbwil-menu-item').click();
    }, extensions);
    await page.locator('#sbwil-tab-scan').click();
    const scan = page.locator('#sbwil-panel-scan');
    const status = scan.locator('form [role="status"]');
    await scan.locator('input[type="radio"][value="text"]').check();
    const scanText = async text => {
        await scan.locator('#sbwil-pasted-text').fill(text);
        await scan.locator('.sbwil-run-button').click();
    };
    await scanText('Default');
    await expect(scan.locator('.sbwil-activated-list li')).toHaveCount(1, { timeout: 60000 });
    await expect.soft(status).toHaveText('Prüfung fertig: 1 Eintrag aktiv.');
    await expect.soft(scan.locator('.sbwil-activated-list strong')).toHaveText('Default');

    await scanText('Default rose');
    await expect(scan.locator('.sbwil-activated-list li')).toHaveCount(5, { timeout: 60000 });
    await expect.soft(status).toHaveText('Prüfung fertig: 5 Einträge aktiv.');

    const saved = scan.locator('select[aria-label="Gespeicherte Ergebnisse"]');
    await saved.focus();
    await expect.soft(saved.locator('option').nth(1)).toHaveText(/^Gespeicherte Lorebooks prüfen · .* · abgeschlossen$/);

    await page.route('**/api/labs/submit', route => route.fulfill({ status: 503, contentType: 'text/plain', body: 'unavailable' }));
    await scan.locator('.sbwil-run-button').click();
    await expect.soft(status).toHaveText('Prüfung gescheitert, das letzte Ergebnis bleibt: Anfrage an Labs schlug fehl: 503.');

    await page.locator('#sbwil-tab-trace').click();
    const trace = page.locator('#sbwil-panel-trace .sbwil-entry-trace').filter({ has: page.locator('summary code', { hasText: /\b0$/ }) }).first();
    await trace.locator('summary').first().click();
    await expect.soft(page.locator('#sbwil-panel-trace .sbwil-trace-rounds')).toContainText('5 Aktivierungen');
    await expect.soft(trace.locator('summary strong')).toHaveText('Default');
    // The lab matches without case, so the text it found is "default".
    await expect.soft(trace.locator('.sbwil-match-summary')).toHaveText('Hauptschlüssel „Default“ passt als ganzes Wort auf „default“.');
    await expect.soft(trace.locator('.sbwil-stage-rail')).toContainText('Hauptschlüssel: Default');
    await expect.soft(trace.locator('.sbwil-stage-rail')).toContainText('Gruppe: Default; Grund: einziger Eintrag der Gruppe');
});

test('World Info Lab offers to recover a batch edit that failed, and offers nothing when there is nothing', async ({ app }) => {
    const account = await openGerman(app);
    await account.post('/api/worldinfo/edit', { name: 'Garden', data: { entries: {
        0: { uid: 0, key: ['rose'], keysecondary: [], content: 'A blue rose.', comment: 'Rose', order: 100, position: 0, disable: false },
    } } });
    const page = await openPage(account);
    let records = [];
    let lookups = 0;
    await page.route('**/api/labs/recovery', route => { lookups += 1; return route.fulfill({ json: records }); });
    await page.evaluate(async path => {
        const { mountRuntimeUi } = await import(`${path}/Neconyan-WorldInfo-Lab/src/ui/runtime.js`);
        mountRuntimeUi();
        document.getElementById('sbwil-menu-item').click();
    }, extensions);
    await page.locator('#sbwil-tab-batch').click();
    const batch = page.locator('#sbwil-panel-batch');
    await batch.locator('.sbwil-batch-form select').first().selectOption('Garden');
    await batch.locator('.sbwil-batch-fields input[type="text"]').fill('blue');
    await batch.locator('.sbwil-batch-form button[type="submit"]').click();
    await expect(batch.locator('.sbwil-preview-count')).toBeVisible({ timeout: 60000 });
    await batch.locator('.sbwil-approval input').check();

    const recover = batch.getByRole('button', { name: 'Gesicherte Änderungen holen', exact: true, includeHidden: true });
    const apply = batch.locator('.sbwil-button-danger');
    /** Apply fails. The looks that come with the focus are over by then, so only the failure itself can bring the row. */
    const failWith = async found => {
        let before;
        await page.route('**/api/labs/submit', async route => {
            await new Promise(resolve => setTimeout(resolve, 1000));
            before = lookups;
            records = found;
            await route.fulfill({ status: 503, json: { notAccepted: true } });
        });
        await apply.click();
        await expect(apply).toBeEnabled();
        await expect(batch.locator('.sbwil-status')).toHaveText('Die Änderungen sind nicht fertig. Anfrage an Labs schlug fehl: 503.');
        await expect.poll(() => lookups).toBeGreaterThan(before);
        await page.unroute('**/api/labs/submit');
    };

    await test.step('nothing to recover', async () => {
        await failWith([]);
        await expect(recover).toBeHidden();
    });
    await test.step('one record to recover', async () => {
        await failWith([{ key: 'fixture-record', label: 'Garden' }]);
        await expect(recover).toBeVisible();
        await expect(batch.locator('select option', { hasText: 'Garden' }).first()).toBeAttached();
    });
});

// ---- Macro Enhanced ----

async function openMacros(app, configureSettings) {
    const account = await openGerman(app, settings => {
        settings.power_user.experimental_macro_engine = true;
        configureSettings?.(settings);
    });
    const page = await openPage(account);
    await page.waitForFunction(() => document.getElementById('me-settings-drawer'));
    await page.evaluate(() => {
        window.NeconyanShell.openIncludedTool('MacroEnhanced');
        window.toastr?.remove();
    });
    const workbench = page.locator('#me-settings-drawer .me-workbench');
    await expect(workbench).toBeVisible();
    return { account, page, workbench };
}

test('Macro Enhanced leaves a macro and a persona called Default as they are', async ({ app }) => {
    const { page, workbench } = await openMacros(app, settings => {
        settings.power_user.personas[settings.user_avatar] = 'Default';
        settings.extension_settings.MacroEnhanced = { ...settings.extension_settings.MacroEnhanced,
            customMacros: [{ id: 'macro', name: 'Default', description: '', template: 'Hello', args: [], enabled: true }] };
    });
    await workbench.locator('#me-tab-setup').click();
    const persona = workbench.locator('[data-me-subject="user"]');
    await persona.getByRole('button', { name: 'they/them', exact: true }).click();
    await persona.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect.soft(persona.locator('.me-subject-title')).toHaveText(/ · Default$/);
    await expect.soft(page.locator('[data-me-live]')).toHaveText('Pronomen für Default gespeichert.');

    await workbench.locator('#me-tab-macros').click();
    const card = workbench.locator('.me-macro-card');
    await expect.soft(card.locator('.me-switch-label')).toHaveText('{{Default}} benutzen');
    await card.locator('[data-me-action="delete"]').click();
    await expect(topDialog(page)).toBeVisible();
    await expect.soft(topDialog(page)).toContainText('{{Default}} löschen?');
    await topDialog(page).locator('.popup-button-ok').click();
    await expect.soft(page.locator('[data-me-live]')).toHaveText('{{Default}} gelöscht.');
});

async function openReference(workbench) {
    await workbench.locator('#me-tab-reference').click();
    const search = workbench.locator('.me-ref-search');
    return {
        find: text => search.fill(text),
        macro: name => workbench.locator('.me-ref-item').filter({ has: workbench.page().locator('.me-ref-item-label', { hasText: `{{${name}` }) }),
        // A single hit is open already.
        open: async item => {
            const head = item.locator('.me-ref-item-head');
            if (await head.getAttribute('aria-expanded') === 'false') await head.click();
        },
    };
}

/** Types a macro with an argument in a field with macro autocomplete; gives the details it shows. */
async function completeMacro(page, name) {
    await page.evaluate(() => {
        const field = document.createElement('textarea');
        field.id = 'macro-autocomplete-probe';
        field.dataset.macros = '';
        field.dataset.macrosAutocomplete = 'always';
        field.style.cssText = 'position: fixed; top: 40%; left: 30%; width: 300px; height: 60px; z-index: 99999;';
        document.body.append(field);
    });
    await page.locator('#macro-autocomplete-probe').fill(`{{${name}::Hallo`);
    const details = page.locator('body > .autoComplete-detailsWrap .autoComplete-details');
    await expect(details.locator('.macro-details-name')).toContainText(name);
    return details;
}

test('the Macro Enhanced Reference is German in closed and open rows, and finds German and English words', async ({ app }) => {
    const { page, workbench } = await openMacros(app);
    const reference = await openReference(workbench);
    await reference.find('replace');
    const replace = reference.macro('replace::');
    await expect(replace).toHaveCount(1);
    await expect.soft(replace.locator('.me-ref-item-summary')).toHaveText('Tauscht z. B. einen Namen überall aus.');

    await reference.find('uppercase');
    const upper = reference.macro('upper::');
    await expect(upper).toHaveCount(1);
    await reference.open(upper);
    await expect.soft(upper.locator('.me-ref-returns')).toHaveText('Rückgabe: der große Text');
    await expect.soft(upper.locator('.me-ref-arg-desc')).toHaveText('Der Text, der groß werden soll.');
    await reference.find('Großbuchstaben');
    await expect.soft(upper).toHaveCount(1);

    await reference.find('Murmelfalle');
    await expect.soft(workbench.locator('.me-ref-item')).toHaveCount(1);
    await reference.find('That matters because');
    const guide = workbench.locator('.me-ref-item');
    await expect(guide).toHaveCount(1);
    await reference.open(guide);
    await expect.soft(guide.locator('.me-ref-paragraph').nth(1)).toHaveText('Eine Murmelfalle: {{if::{{.hp}} > 0}} gibt {{if}} nur Text, und der ist nie leer.');

    // Macro autocomplete shows the same argument text after a dash, in the hint and in the details below it.
    const details = await completeMacro(page, 'upper');
    await expect.soft(details.locator('.macro-ac-hint-desc')).toHaveText('— Der Text, der groß werden soll.');
    await expect.soft(details.locator('.macro-arg-desc')).toHaveText('— Der Text, der groß werden soll.');
});

test('Macro Enhanced leaves the descriptions of a person\'s own macro as typed in the Reference and in autocomplete', async ({ app }) => {
    const macro = (name, description, args = []) => ({ id: name, name, description, template: 'Hello', args, enabled: true });
    const { page, workbench } = await openMacros(app, settings => {
        settings.extension_settings.MacroEnhanced = { ...settings.extension_settings.MacroEnhanced,
            customMacros: [macro('shout', 'Converts text to uppercase.'), macro('shoutmore', ''),
                macro('whisper', '', [{ name: 'words', description: 'The text to convert to uppercase.', optional: false }])] };
    });
    const reference = await openReference(workbench);
    await reference.find('shout');
    const own = reference.macro('shout}}');
    await expect(own).toHaveCount(1);
    await expect.soft(own.locator('.me-ref-item-summary')).toHaveText('Converts text to uppercase.');
    await reference.open(own);
    await expect.soft(own.locator('.me-ref-description')).toHaveText('Converts text to uppercase.');
    // Without a description the row shows a sentence of the app.
    await expect.soft(reference.macro('shoutmore}}').locator('.me-ref-item-summary')).toHaveText('Eigenes Makro.');

    await reference.find('Großbuchstaben');
    await expect(reference.macro('upper::')).toHaveCount(1);
    await expect.soft(own).toHaveCount(0);

    const details = await completeMacro(page, 'whisper');
    await expect.soft(details.locator('.macro-ac-hint-desc')).toHaveText('— The text to convert to uppercase.');
    await expect.soft(details.locator('.macro-arg-desc')).toHaveText('— The text to convert to uppercase.');
});

test('Macro Enhanced counts 1 and 5 unused variables and reports a failed check in German', async ({ app }) => {
    const names = ['one', 'two', 'three', 'four', 'five'];
    const { page, workbench } = await openMacros(app, settings => {
        settings.extension_settings.variables = { global: Object.fromEntries(names.map(name => [name, 'value'])) };
    });
    let count = 1;
    await page.route('**/api/global-variables/unused', route => count
        ? route.fulfill({ json: { unused: names.slice(0, count), used: names.slice(count), checked: { Lorebook: count }, unreadable: count } })
        : route.fulfill({ status: 500, contentType: 'text/plain', body: 'broken' }));
    const globals = workbench.locator('[data-me-globals]');
    await globals.locator('summary').click();
    const remove = globals.getByRole('button', { name: 'Unbenutzte entfernen', exact: true });
    for (const [found, question, skipped] of [
        [1, '1 unbenutzte globale Variable entfernen?', '1 Datei war nicht lesbar.'],
        [5, '5 unbenutzte globale Variablen entfernen?', '5 Dateien waren nicht lesbar.'],
    ]) {
        count = found;
        await remove.click();
        await expect(topDialog(page)).toBeVisible();
        await expect.soft(topDialog(page)).toContainText(question);
        await expect.soft(topDialog(page)).toContainText(skipped);
        await topDialog(page).locator('.popup-button-cancel').click();
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    }
    count = 0;
    await remove.click();
    await expect.soft(workbench.locator('[data-me-globals-status]')).toHaveText('Globale Variablen nicht geprüft: Der Server konnte sie nicht prüfen (500).');
});

test('the cache audit window is German while /me-audit answers in English', async ({ app }) => {
    const { account, page, workbench } = await openMacros(app);
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'Clock', description: 'It is {{time}}.', first_mes: 'Hello.' } });
    expect(created.ok()).toBe(true);
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        window.NeconyanShell.openIncludedTool('MacroEnhanced');
    }, await created.text());
    await workbench.locator('#me-tab-chat').click();
    await workbench.getByRole('button', { name: 'Cache prüfen', exact: true }).click();
    await expect(workbench.locator('.me-audit-card').first()).toBeVisible();
    await expect.soft(workbench.locator('.me-audit-config')).toContainText('Cache-Dauer: fünf Minuten.');
    await expect.soft(workbench.locator('.me-audit-card').filter({ hasText: '{{time}}' }).locator('.me-pill')).toHaveText('Figurenkarte');

    const report = await page.evaluate(async () => (await window.SillyTavern.getContext().executeSlashCommandsWithOptions('/me-audit')).pipe);
    expect(report).toMatch(/^Cache audit: caching depth: .*, system-prompt cache: off, TTL: 5m\n/);
    expect(report).toMatch(/^- Character: description: \{\{time\}\} \[\w+\]\. Caching looks off or unknown\. It would cost money if enabled\. \([A-Z][^)]+\)$/m);
});

// ---- Time Machine ----

test('Time Machine shows a character and a preset called Default, their versions and a failed cleanup in German', async ({ app }) => {
    const account = await openGerman(app);
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'Default', description: 'Now.', first_mes: 'Hello.' } });
    expect(created.ok()).toBe(true);
    const avatar = await created.text();
    const page = await openPage(account);
    await page.evaluate(async ({ path, avatar }) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = `${path}/style.css`;
        document.head.append(link);
        await window.SillyTavern.getContext().getCharacters();
        const snapshots = await import(`${path}/src/store.js`);
        await snapshots.save({ kind: 'character', target: avatar, label: 'Default', data: { name: 'Default', description: 'Before.' } }, { skipPrune: true });
        for (let version = 1; version <= 5; version++) {
            await snapshots.save({ kind: 'preset', target: 'openai/Default copy', label: 'Default', data: { temperature: version / 10 } }, { skipPrune: true });
        }
        snapshots.getSettings().keepPerTarget = 2;
        await snapshots.commitSettings();
        void (await import(`${path}/src/ui.js`)).openTimeMachine();
    }, { path: `${extensions}/Neconyan-Time-Machine`, avatar });
    const character = page.locator('.sbctm-target[data-kind="character"]');
    const preset = page.locator('.sbctm-target[data-kind="preset"]');
    await expect(character).toHaveCount(1);
    await expect.soft(character.locator('.sbctm-target-name')).toHaveText('Default');
    await expect.soft(character.locator('.sbctm-target-meta')).toHaveText(/^1 Version · /);
    await expect.soft(preset.locator('.sbctm-target-meta')).toHaveText(/^5 Versionen · /);

    await character.click();
    await expect.soft(page.locator('.sbctm-heading')).toHaveText('Default');
    await expect.soft(page.locator('.sbctm-sub')).toHaveText('1 Version gespeichert');
    await page.locator('.sbctm-delete').click();
    await expect.soft(topDialog(page).locator('p')).toHaveText(/^Default, gespeichert .+\. Diese Version wird endgültig gelöscht\.$/);
    await topDialog(page).locator('.popup-button-cancel').click();

    await preset.click();
    await expect.soft(page.locator('.sbctm-sub')).toHaveText('5 Versionen gespeichert');
    await page.route('**/api/files/delete', route => route.fulfill({ status: 500, contentType: 'text/plain', body: 'broken' }));
    await page.getByRole('button', { name: 'Vergleichen', exact: true }).first().click();
    await page.getByRole('button', { name: 'Diese Version wiederherstellen', exact: true }).click();
    await topDialog(page).locator('.popup-button-ok').click();
    await expect.soft(page.locator('.sbctm-status')).toHaveText('Default ist wiederhergestellt; alte Stände ließen sich nicht aufräumen.', { timeout: 30000 });
});

// ---- Deep Swipe ----

test('the Deep Swipe hint is German and keeps its two code names', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    const hint = page.locator('.deep-swipe-extension_block:has(#deep_swipe_impersonation_prompt) > small');
    await expect(hint).toBeAttached();
    await expect.soft(hint).toHaveText('Mit {{user}} steht dein Name da, mit {{input}} die ursprüngliche Nachricht.');
    await expect.soft(hint.locator('code')).toHaveText(['{{user}}', '{{input}}']);
});
