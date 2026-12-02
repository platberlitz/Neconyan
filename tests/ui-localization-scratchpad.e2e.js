/* global document, navigator, window */
/* eslint-disable playwright/no-conditional-in-test -- Phone, desktop, capture and language variants share one script. */
/* eslint-disable playwright/expect-expect -- The shared `check` helper is `expect`, or `expect.soft` in the baseline probe. */
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

const check = process.env.NECONYAN_SCRATCHPAD_L10N_SOFT === '1' ? expect.soft : expect;

const BOOK = 'Harbour L10n';
const STORY_MARKER = 'STORY_E2E_SECRET';
const HARBOUR_MARKER = 'HARBOUR_E2E_CONTROL';

// Test-only German. Every value is injected through the same route on the base and candidate builds.
const GERMAN = {
    // Names and text that must stay exactly as authored.
    History: 'Verlauf',
    Continue: 'Weiter',
    Default: 'Standard',
    'Work in progress': 'Work läuft',
    // Fixed Scratchpad captions.
    'Change ${0}\'s ${1}': '${1} von ${0} geändert',
    description: 'Beschreibung',
    'Edit lorebook entry ${0} in ${1}': 'Lorebucheintrag ${0} in ${1} bearbeiten',
    'Message #${0} from ${1}': 'Nachricht Nr. ${0} von ${1}',
    'Rewrite message #${0}': 'Nachricht Nr. ${0} umschreiben',
    'After message #${0}': 'Nach Nachricht Nr. ${0}',
    'New message from ${0}': 'Neue Nachricht von ${0}',
    'Activation settings': 'Aktivierungseinstellungen',
    Entry: 'Eintrag',
    'Entry ${0}': 'Eintrag ${0}',
    'Where: ': 'Wo: ',
    'What: ': 'Was: ',
    Order: 'Reihenfolge',
    Untitled: 'Ohne Titel',
    None: 'Keine',
    'Level ${0}': 'Stufe ${0}',
    'Use global': 'Global verwenden',
    Off: 'Aus',
    'Compare with a second connection': 'Mit einer zweiten Verbindung vergleichen',
    'Problem checks': 'Problemprüfungen',
    'Current preset': 'Aktuelle Voreinstellung',
    'Rehearse the next story reply using the shared context.': 'Probe die nächste Story-Antwort mit dem geteilten Kontext.',
    'Rehearse the next story reply using this unsaved change: ${0}.': 'Probe die nächste Story-Antwort mit dieser ungespeicherten Änderung: ${0}.',
    'I shared ${0}. Please continue.': 'Ich habe ${0} geteilt. Bitte fahre fort.',
    'Scratchpad request failed (${0}).': 'Scratchpad-Anfrage fehlgeschlagen (${0}).',
    'Change saved.': 'Änderung gespeichert.',
    'Check this change before it is saved.': 'Prüfe diese Änderung, bevor sie gespeichert wird.',
    'Try before saving': 'Vor dem Speichern testen',
    Changes: 'Änderungen',
    'View before & after': 'Vorher und nachher ansehen',
    'Copy previous text': 'Vorherigen Text kopieren',
    'Share & continue': 'Teilen und fortfahren',
    'Turn on only': 'Nur einschalten',
    'Not now': 'Jetzt nicht',
    'Save ticked changes': 'Markierte Änderungen speichern',
    'Using recent': 'Letzte verwenden',
    'Changes you saved from Scratchpad here, newest first. Undo puts the previous text back if nothing else has changed it since.': 'Änderungen, die du hier in Scratchpad gespeichert hast, neueste zuerst. Rückgängig stellt den vorherigen Text wieder her, wenn nichts anderes ihn seither geändert hat.',
    'scoped.count.scratchpad_review_all_other': 'Alle ${0} Änderungen prüfen',
    'scoped.count.scratchpad_review_all_one': '${0} offene Änderung prüfen',
    'scoped.count.scratchpad_review_other': '${0} Änderungen prüfen',
    'scoped.count.scratchpad_review_one': '${0} Änderung prüfen',
    'Sample heading': '<b>Überschrift</b>',
    'Sample text for this CSS. No HTML block was included.': 'Beispieltext für dieses CSS. Kein HTML wurde mitgeschickt.',
    'Sample link': 'Beispiellink',
    'Sample button': 'Beispielknopf',
    and: 'und',
    'scoped.scratchpad.HIS-01': 'Änderungsverlauf',
    'scoped.scratchpad.where_book_entry': '${0}, Eintrag ${1}',
    'scoped.scratchpad.lorebook_range_default': 'Lorebook ${0} muss eine ganze Zahl von ${1} bis ${2} sein oder null für den Buchstandard.',
    'scoped.scratchpad.lorebook_range_off': 'Lorebook ${0} muss eine ganze Zahl von ${1} bis ${2} sein oder null für aus.',
    'scoped.scratchpad.character_number': 'Verwende eine Zahl von ${0} bis ${1} für ${2}.',
    'scoped.scratchpad.character_number_whole': 'Verwende eine ganze Zahl von ${0} bis ${1} für ${2}.',
};

const CHANGES = [
    { type: 'character', character: 'Durable Nova', field: 'description', value: 'Nova waits by the quiet harbour.' },
    { type: 'character', character: 'Durable Nova', field: 'extensions.talkativeness', value: 0.5 },
    { type: 'lorebook', action: 'edit', book: BOOK, uid: 1, order: 5 },
    { type: 'lorebook', action: 'edit', book: BOOK, uid: 1, scanDepth: 1001 },
];
const SHARE = '```neconyan-share-request\n{"items":["preset","problems"]}\n```';
const CSS = '```css\n.mes_text p { color: tomato; }\n```';
const ASSISTANT_TEXT = `Four small fixes.\n${CHANGES.map(change => '```scratchpad-change\n' + JSON.stringify(change) + '\n```').join('\n')}\n${SHARE}\n${CSS}`;

async function localise(account, language) {
    await account.context.addInitScript(value => window.localStorage.setItem('language', value), language);
    if (language !== 'de-de') return;
    await account.context.route(/\/locales\/(?:neconyan\/)?de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        const dictionary = await response.json();
        Object.assign(dictionary, GERMAN);
        await route.fulfill({ response, json: dictionary });
    });
}

async function prepare(app, { phone = false, language = 'de-de' } = {}) {
    const account = await app.account({
        phone,
        contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {},
        activeConnection: true,
        configureSettings(saved) {
            saved.extension_settings.connectionManager.profiles.push({ id: 'default', name: 'Default', api: 'custom', mode: 'cc', model: '', 'api-url': app.provider.url });
        },
    });
    if (phone) await installIPhoneSafari(account.context, { standalone: true });
    await localise(account, language);
    await account.context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const merge = data => account.context.request.post('/api/characters/merge-attributes', { headers: account.headers, data: { avatar: account.avatar, data } });
    check((await merge({ extensions: { world: BOOK } })).ok()).toBe(true);
    await account.post('/api/worldinfo/edit', {
        name: BOOK,
        data: {
            entries: {
                0: { uid: 0, comment: 'History', key: ['hafen'], content: 'The old harbour record.' },
                1: { uid: 1, comment: '', key: [], content: 'An untitled note.' },
                2: { uid: 2, comment: 'Story Secret', key: ['story'], content: STORY_MARKER },
                3: { uid: 3, comment: 'Harbour Control', key: ['harbour'], content: HARBOUR_MARKER },
            },
        },
    });
    const page = await account.open({ workspace: false });
    await check(page.locator('html')).toHaveAttribute('lang', language);
    const selectStory = () => page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        await context.selectCharacterById(context.characters.findIndex(item => item.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    await selectStory();
    await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1)?.mes ?? null)).toBe('Hello.');
    await page.evaluate(async () => {
        const core = await import('/script.js');
        core.chat.push({ name: 'Durable Nova', is_user: false, is_system: false, send_date: '2026-12-01', mes: 'Continue', extra: {} });
        core.chat.push({ name: 'Durable Nova', is_user: false, is_system: false, send_date: '2026-12-01', mes: 'The harbour is quiet.', extra: {} });
        await core.saveChatConditional();
    });
    return { account, page, selectStory };
}

async function openScratchpad(page) {
    await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
    await check(page.locator('.scratchpad-composer')).toBeEnabled();
}

async function seedCards(account, page) {
    await openScratchpad(page);
    const source = await page.evaluate(async () => {
        const context = await import('/scripts/scratchpad/context.js');
        return context.wireSource(context.currentSource());
    });
    check(source.kind).toBe('roleplay');
    await account.post('/api/scratchpad/session/import', { source, session: { name: 'L10n', messages: [{ role: 'assistant', text: ASSISTANT_TEXT }] } });
    await openScratchpad(page);
    await check(page.locator('.scratchpad-change')).toHaveCount(4);
}

const card = (page, index) => page.locator('.scratchpad-change').nth(index);
const review = (page, index) => card(page, index).locator('.scratchpad-change-actions button').first();
const dialog = page => page.locator('dialog[open]').last();

async function openLoreDrawer(page) {
    await page.locator('#scratchpad-tab-context').click();
    await page.locator('#scratchpad-context-tab-sharing').click();
    const drawer = page.locator('details.scratchpad-drawer[data-context-drawer="lore"]');
    if (!await drawer.evaluate(element => element.open)) await drawer.locator(':scope > summary').click();
    const book = drawer.locator('.scratchpad-lore-book').first();
    await check(book).toBeVisible();
    if (!await book.evaluate(element => element.open)) await book.locator(':scope > summary').click();
    await check(drawer.locator('.scratchpad-lore-entry').first()).toBeVisible();
    return drawer;
}

async function openPicksDrawer(page) {
    await page.locator('#scratchpad-tab-context').click();
    await page.locator('#scratchpad-context-tab-sharing').click();
    const drawer = page.locator('details.scratchpad-drawer[data-context-drawer="picks"]');
    if (!await drawer.evaluate(element => element.open)) await drawer.locator(':scope > summary').click();
    await check(drawer.locator('.scratchpad-pick-text').first()).toBeVisible();
    return drawer;
}

async function sendScratchpad(page, account, text) {
    await page.locator('.scratchpad-composer').fill(text);
    const pending = page.waitForResponse(response => response.url().endsWith('/api/scratchpad/send'));
    await page.locator('.scratchpad-send').click();
    const response = await pending;
    check(response.ok(), await response.text()).toBe(true);
    await account.settled((await response.json()).job.id);
    await check(page.locator('.scratchpad-message.is-assistant.is-pending')).toHaveCount(0);
}

async function sendRehearse(page, account) {
    if (!await page.locator('.scratchpad-rehearse').isVisible()) await page.locator('.scratchpad-plus').click();
    const pending = page.waitForResponse(response => response.url().endsWith('/api/scratchpad/send'));
    await page.locator('.scratchpad-rehearse').click();
    const response = await pending;
    check(response.ok(), await response.text()).toBe(true);
    await account.settled((await response.json()).job.id);
    await check(page.locator('.scratchpad-message.is-assistant.is-pending')).toHaveCount(0);
}

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} keeps authored Scratchpad text and localises its captions`, async ({ app }) => {
        test.setTimeout(240000);
        const { account, page } = await prepare(app, { phone });
        // The observer is running when a planted caption changes; the panel checks below are real controls.
        await page.evaluate(() => {
            const control = document.createElement('span');
            control.id = 'm145-observer-control';
            control.hidden = true;
            control.textContent = 'Work in progress';
            document.body.append(control);
        });
        await check(page.locator('#m145-observer-control')).toHaveText('Work läuft');

        await openScratchpad(page);
        const picks = await openPicksDrawer(page);
        const texts = await picks.locator('.scratchpad-pick-text').allTextContents();
        check(texts).toContain('Continue');
        check(texts.join('\n')).not.toContain('Weiter');

        const lore = await openLoreDrawer(page);
        const titles = await lore.locator('.scratchpad-lore-entry strong').allTextContents();
        check(titles).toContain('History');
        check(titles).toContain('Eintrag 1');
        check(titles.join('\n')).not.toContain('Verlauf');

        await page.locator('#scratchpad-context-tab-replies').click();
        const assistant = page.locator('[id^="scratchpad-connection-"]').first();
        const compare = page.locator('#scratchpad-compare-connection');
        await assistant.selectOption('default');
        await compare.selectOption('default');
        await check(assistant.locator('option:checked')).toHaveText('Default');
        await check(compare.locator('option:checked')).toHaveText('Default');
        await check(compare.locator('option[value=""]')).toHaveText('Aus');
        await check(page.locator('label[for="scratchpad-compare-connection"]')).toHaveText('Mit einer zweiten Verbindung vergleichen');
        await assistant.selectOption('durable');
        await compare.selectOption('');

        await page.locator('#scratchpad-tab-chat').click();
        await seedCards(account, page);
        await check(card(page, 0).locator('.scratchpad-change-title span')).toHaveText('Beschreibung von Durable Nova geändert');
        await check(card(page, 1).locator('.scratchpad-change-title span')).toHaveText('Gesprächigkeit von Durable Nova geändert');
        await check(card(page, 2).locator('.scratchpad-change-title span')).toHaveText('Lorebucheintrag 1 in Harbour L10n bearbeiten');
        await check(card(page, 3).locator('.scratchpad-change-reason')).toContainText('Lorebook scanDepth muss eine ganze Zahl von 0 bis 1000 sein oder null für den Buchstandard.');

        // Where, What and the settings table on the real Review.
        await review(page, 2).click();
        let popup = dialog(page);
        await check(popup.locator('p').filter({ hasText: 'Wo:' }).locator('span')).toHaveText('Harbour L10n, Eintrag 1');
        await check(popup.locator('p').filter({ hasText: 'Was:' }).locator('span')).toHaveText('Aktivierungseinstellungen');
        await check(popup.locator('.scratchpad-setting-diff')).toContainText('Reihenfolge');
        await check(popup.locator('.scratchpad-setting-diff')).toContainText('100');
        await popup.locator('.popup-button-ok').click();
        await check(card(page, 2)).toHaveClass(/is-applied/);

        // Review all shows the same translated rows for every open change.
        await page.locator('.scratchpad-review-all').click();
        popup = dialog(page);
        await check(popup).toContainText('Wo:');
        await check(popup).toContainText('Was:');
        await check(popup).toContainText('Beschreibung von Durable Nova geändert');
        await popup.locator('.popup-button-cancel').click();

        // An edited character number is refused when the review saves, with the same complete frame.
        await review(page, 1).click();
        popup = dialog(page);
        await popup.locator('.scratchpad-review-editor').fill('2');
        await popup.locator('.popup-button-ok').click();
        await check(page.locator('#toast-container')).toContainText('Verwende eine Zahl von 0 bis 1 für Gesprächigkeit.');

        // A client failure is shown in the interface language, not as an English fragment.
        await page.route('**/api/scratchpad/send', route => route.fulfill({ status: 418, contentType: 'application/json', body: '{}' }), { times: 1 });
        await page.locator('.scratchpad-composer').fill('This send fails.');
        await page.locator('.scratchpad-send').click();
        await check(page.locator('#toast-container')).toContainText('Scratchpad-Anfrage fehlgeschlagen (418).');
        await page.unroute('**/api/scratchpad/send');

        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'A quiet reply.' } }] };
        await page.evaluate(() => window.toastr.remove());
        await page.locator('.scratchpad-composer').fill('');
        await sendRehearse(page, account);
        let call = app.provider.calls.at(-1);
        check(call.messages.at(-1).content).toBe('Probe die nächste Story-Antwort mit dem geteilten Kontext.');
        await check(page.locator('.scratchpad-message.is-user').last()).toContainText('Probe die nächste Story-Antwort mit dem geteilten Kontext.');
        const blankContext = call.messages.map(message => message.content).join('\n');
        check(blankContext).not.toContain(STORY_MARKER);
        check(blankContext).toContain(HARBOUR_MARKER);

        // Typing the keyword does share the entry.
        await sendScratchpad(page, account, 'story');
        call = app.provider.calls.at(-1);
        check(call.messages.map(message => message.content).join('\n')).toContain(STORY_MARKER);

        // Try first sends the localised title, while the model's rehearsal note stays English.
        await card(page, 0).locator('.scratchpad-change-try').click();
        const trial = page.waitForResponse(response => response.url().endsWith('/api/scratchpad/send'));
        const trialResponse = await trial;
        check(trialResponse.ok(), await trialResponse.text()).toBe(true);
        await account.settled((await trialResponse.json()).job.id);
        call = app.provider.calls.at(-1);
        check(call.messages.at(-1).content).toBe('Probe die nächste Story-Antwort mit dieser ungespeicherten Änderung: Beschreibung von Durable Nova geändert.');
        check(call.messages.map(message => message.content).join('\n')).toContain('Change: Change Durable Nova\'s description');
        await check(card(page, 0)).toBeVisible();

        // Share & continue sends the localised fixed message, never the assistant's reason.
        await page.locator('.scratchpad-share-accept').click();
        const shared = page.waitForResponse(response => response.url().endsWith('/api/scratchpad/send'));
        const sharedResponse = await shared;
        check(sharedResponse.ok(), await sharedResponse.text()).toBe(true);
        await account.settled((await sharedResponse.json()).job.id);
        call = app.provider.calls.at(-1);
        check(call.messages.at(-1).content).toBe('Ich habe Aktuelle Voreinstellung und Problemprüfungen geteilt. Bitte fahre fort.');

        // The CSS-only preview translates its four sample captions through text nodes.
        await page.locator('.scratchpad-code-preview').first().click();
        popup = dialog(page);
        const frame = popup.frameLocator('.scratchpad-html-preview-frame');
        await check(frame.locator('h2')).toHaveText('<b>Überschrift</b>');
        await check(frame.locator('b')).toHaveCount(0);
        await popup.locator('.popup-button-ok').click();

        // Saved Where/What and before/after keep the language used at save time; the title follows the page.
        await page.locator('#scratchpad-tab-sessions').click();
        await page.locator('.scratchpad-history-open').click();
        popup = dialog(page);
        await check(popup.locator('.scratchpad-history-title')).toHaveText('Lorebucheintrag 1 in Harbour L10n bearbeiten');
        await check(popup.locator('.scratchpad-history-meta')).toContainText('Harbour L10n, Eintrag 1');
        await check(popup.locator('.scratchpad-history-meta')).toContainText('Aktivierungseinstellungen');
        await check(popup.locator('.scratchpad-history-text.is-before')).toContainText('Reihenfolge: 100');
        await popup.locator('.popup-button-ok').click();

        await page.evaluate(() => window.localStorage.setItem('language', 'en'));
        await page.addInitScript(() => window.localStorage.setItem('language', 'en'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        await page.evaluate(async avatar => {
            const context = window.SillyTavern.getContext();
            await context.getCharacters();
            await context.selectCharacterById(context.characters.findIndex(item => item.avatar === avatar), { switchMenu: false });
        }, account.avatar);
        await openScratchpad(page);
        await page.locator('#scratchpad-tab-sessions').click();
        await page.locator('.scratchpad-history-open').click();
        popup = dialog(page);
        await check(popup.locator('.scratchpad-history-title')).toHaveText('Edit lorebook entry 1 in Harbour L10n');
        await check(popup.locator('.scratchpad-history-meta')).toContainText('Harbour L10n, Eintrag 1');
        await check(popup.locator('.scratchpad-history-meta')).toContainText('Aktivierungseinstellungen');
        await popup.locator('.scratchpad-history-entry details summary').first().click();
        await check(popup.locator('.scratchpad-history-text.is-before')).toContainText('Reihenfolge: 100');
        await popup.locator('.scratchpad-history-copy').click();
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Reihenfolge: 100');
    });
}

test('English Scratchpad requests stay byte-identical', async ({ app }) => {
    test.setTimeout(180000);
    const { account, page } = await prepare(app, { language: 'en' });
    app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'A quiet reply.' } }] };
    await seedCards(account, page);

    await page.locator('.scratchpad-composer').fill('');
    await page.locator('.scratchpad-plus').click();
    let pending = page.waitForResponse(item => item.url().endsWith('/api/scratchpad/send'));
    await page.locator('.scratchpad-rehearse').click();
    let response = await pending;
    check(response.ok(), await response.text()).toBe(true);
    await account.settled((await response.json()).job.id);
    let call = app.provider.calls.at(-1);
    check(call.messages.at(-1).content).toBe('Rehearse the next story reply using the shared context.');
    let context = call.messages.map(message => message.content).join('\n');
    check(context).not.toContain(STORY_MARKER);
    check(context).toContain(HARBOUR_MARKER);

    await card(page, 0).locator('.scratchpad-change-try').click();
    pending = page.waitForResponse(response => response.url().endsWith('/api/scratchpad/send'));
    response = await pending;
    check(response.ok(), await response.text()).toBe(true);
    await account.settled((await response.json()).job.id);
    call = app.provider.calls.at(-1);
    check(call.messages.at(-1).content).toBe('Rehearse the next story reply using this unsaved change: Change Durable Nova\'s description.');

    await page.locator('.scratchpad-share-accept').click();
    pending = page.waitForResponse(item => item.url().endsWith('/api/scratchpad/send'));
    response = await pending;
    check(response.ok(), await response.text()).toBe(true);
    await account.settled((await response.json()).job.id);
    call = app.provider.calls.at(-1);
    check(call.messages.at(-1).content).toBe('I shared Current preset and Problem checks. Please continue.');
});

const capture = process.env.NECONYAN_SCRATCHPAD_L10N_CAPTURE === '1';
const phase = process.env.NECONYAN_SCRATCHPAD_L10N_PHASE || 'candidate';

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} Scratchpad localisation evidence (${phase})`, async ({ app }) => {
        // eslint-disable-next-line playwright/no-skipped-test -- Opt-in evidence run, not part of the functional suite.
        test.skip(!capture, 'Set NECONYAN_SCRATCHPAD_L10N_CAPTURE=1 to capture before/after screenshots.');
        test.setTimeout(240000);
        const size = phone ? 'phone' : 'desktop';
        const directory = path.resolve('../screenshots/scratchpad-l10n-source');
        const shot = name => path.join(directory, `${name}-${size}-${phase}.png`);
        const { account, page } = await prepare(app, { phone });
        await openScratchpad(page);
        const picks = await openPicksDrawer(page);
        await picks.locator('.scratchpad-pick-text').nth(1).scrollIntoViewIfNeeded();
        await settleCssTransitions(page);
        await page.screenshot({ path: shot('de-picks') });
        await picks.locator(':scope > summary').click();
        const lore = await openLoreDrawer(page);
        await settleCssTransitions(page);
        await page.screenshot({ path: shot('de-lore') });
        await lore.locator(':scope > summary').click();
        await page.locator('#scratchpad-tab-chat').click();
        await seedCards(account, page);
        await card(page, 0).scrollIntoViewIfNeeded();
        await settleCssTransitions(page);
        await page.screenshot({ path: shot('de-cards') });
        await review(page, 2).click();
        await settleCssTransitions(page);
        await page.screenshot({ path: shot('de-review') });
        await dialog(page).locator('.popup-button-ok').click();
        await check(card(page, 2)).toHaveClass(/is-applied/);
        await page.locator('#scratchpad-tab-sessions').click();
        await page.locator('.scratchpad-history-open').click();
        await dialog(page).locator('.scratchpad-history-entry details summary').first().click();
        await settleCssTransitions(page);
        await page.screenshot({ path: shot('de-history') });
        await page.locator('dialog[open] .popup-button-ok').click();

        await page.evaluate(() => window.localStorage.setItem('language', 'en'));
        await page.addInitScript(() => window.localStorage.setItem('language', 'en'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        await page.evaluate(async avatar => {
            const context = window.SillyTavern.getContext();
            await context.getCharacters();
            await context.selectCharacterById(context.characters.findIndex(item => item.avatar === avatar), { switchMenu: false });
        }, account.avatar);
        await openScratchpad(page);
        await page.locator('#scratchpad-tab-sessions').click();
        await page.locator('.scratchpad-history-open').click();
        await dialog(page).locator('.scratchpad-history-entry details summary').first().click();
        await settleCssTransitions(page);
        await page.screenshot({ path: shot('en-history') });
    });
}
