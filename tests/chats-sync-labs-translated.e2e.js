/* global globalThis, document, window */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { openSceneGroup, textReply } from './group-chat-fixture.js';
import { optionConflicts } from './preset-update-fixtures.js';

const chatSaved = 'The chat was saved by another change (an edit, a new message, or an extension rewriting messages) after this was requested, so it was stopped instead of saving over that change. Try again.';
const everyMethodOff = 'Every method starts off. Enabling one only permits manual transfers; nothing syncs automatically. Deletions never travel to another installation.';
const tooSmall = 'The selected connection context is too small for a distillation response.';

// Every caption these cases read is here, so a failure is never just a missing translation.
const captions = {
    'Default': 'Standard',
    // Group chats
    'Whisper: ${0}': 'Alter Satz: ${0}',
    'scoped.group.member_muted': 'Stumm',
    'Away': 'Fort',
    'speaks next': 'spricht als Nächste',
    'up next': 'gleich dran',
    'Chattiness ${0}%': 'Redelust ${0} %',
    '${0}: speak next / now': '${0}: gleich oder jetzt sprechen',
    'scoped.group.here': 'Da',
    'scoped.group.speaks_position': 'spricht als Nr. ${0}',
    'scoped.group.queue_position': 'Platz ${0} in der Reihe',
    'scoped.group.next_one': 'Gleich: ${0}',
    'scoped.group.next_more': 'Gleich: ${0} +${1}',
    'scoped.group.member_away': '${0} ist fort',
    'scoped.group.whisper_one': 'Geflüstert an ${0}',
    'scoped.group.face_next': 'gleich',
    'scoped.group.label_muted': 'stumm geschaltet',
    'scoped.group.label_away': 'gerade fort',
    'scoped.group.details_for': 'Mehr über ${0}',
    // Device sync
    'Encrypted file': 'Verschlüsselte Datei',
    'Review required': 'Bitte prüfen',
    'Conflicts and preserved copies': 'Konflikte und aufbewahrte Kopien',
    'The sync connection failed or timed out. Check the address and credentials, then retry manually.': 'Die Verbindung ist gescheitert.',
    'scoped.device_sync.recover': '${0} wiederherstellen',
    [everyMethodOff]: 'Am Anfang ist jede Methode aus; nichts läuft von allein.',
    // Chat recovery
    'Missing': 'Fehlt',
    'Chat': 'Chat-Datei',
    'Review changed files': 'Geänderte Dateien prüfen',
    'Check transferred data': 'Übertragene Daten prüfen',
    'scoped.count.recovery_files_checked_one': '${0} geschützte Datei geprüft.',
    'scoped.count.recovery_files_checked_other': '${0} geschützte Dateien geprüft.',
    'scoped.count.recovery_changed_one': '${0} wurde außerhalb geändert.',
    'scoped.count.recovery_changed_other': '${0} wurden außerhalb geändert.',
    'scoped.count.recovery_can_repair_one': 'Fertig. ${0} Datei ist reparierbar.',
    'scoped.count.recovery_can_repair_other': 'Fertig. ${0} Dateien sind reparierbar.',
    'scoped.count.recovery_leave_out_one': 'Diese Datei wird ausgelassen:',
    'scoped.count.recovery_leave_out_other': 'Diese ${0} Dateien werden ausgelassen:',
    'Chats checked: ${0}. Character cards: ${1}. Groups: ${2}.': 'Chats: ${0}. Karten: ${1}. Gruppen: ${2}.',
    'Missing chat file: ${0}': 'Chat-Datei fehlt: ${0}',
    'The file is larger than ${0} MB.': 'Die Datei ist größer als ${0} MB.',
    'scoped.chat_recovery.cards': 'Karten',
    'scoped.chat_recovery.last_repair': 'Zuletzt repariert: ${0}',
    'scoped.chat_recovery.backup_file': 'Sicherung: ${0}',
    // Labs
    'Distill this chat': 'Diesen Chat auswerten',
    'Check previous request': 'Letzte Anfrage prüfen',
    'The distillation could not be submitted': 'Die Auswertung ging nicht hinaus',
    'Check the selected chat, lorebook and connection, then try Distill again.': 'Prüfe die Auswahl.',
    'The distillation failed while generating: ${0}. ${1}': 'Die Auswertung ist gescheitert: ${0}. ${1}',
    'Previous distillation: ${0}. You can distill with current selections.': 'Letzte Auswertung: ${0}. Du kannst neu beginnen.',
    'You can distill with current selections.': 'Du kannst neu beginnen.',
    'The ${0} prompt template this preset uses is missing.': 'Die Vorlage für ${0} fehlt.',
    [tooSmall]: 'Der Kontext der Verbindung ist zu klein.',
    'Get both replies': 'Beide Antworten holen',
    'The model returned an empty reply.': 'Das Modell hat nichts geantwortet.',
    // Replies
    'Rewrite reply with AI': 'Antwort umschreiben',
    'Could not rewrite the reply. The model returned no text.': 'Die Antwort wurde nicht umgeschrieben. Das Modell gab keinen Text zurück.',
    'Delete this Conversation message?': 'Diese Nachricht löschen?',
    [chatSaved]: 'Der Chat wurde inzwischen geändert. Versuche es noch einmal.',
    'The text written so far was saved in this chat.': 'Der bisherige Text steht im Chat.',
    // Preset update
    'New in ${0}': 'Neu in ${0}',
    'scoped.preset_update.updated': 'Geändert',
    'scoped.preset_update.title_set': 'Gruppe „${1}“ in ${0}',
    'scoped.preset_update.title_set_name': 'Gruppenname in ${0}',
    'scoped.preset_update.title_set_mode': 'Art der Gruppe „${1}“ in ${0}',
    'scoped.preset_update.title_option': 'Option „${1}“ in ${0}',
    'scoped.preset_update.title_option_name': 'Name der Option „${1}“ in ${0}',
    'scoped.preset_update.title_option_text': 'Text der Option „${1}“ in ${0}',
    // New preset
    'Help me choose': 'Hilf mir',
    'Roleplay': 'Rollenspiel',
    'Miso will set: ${0} instructions, replies up to about ${1} tokens, creativity ${2}. You can change all of it later.': 'Miso nimmt: ${0}, ${1} Token, Kreativität ${2}.',
    'Yours, kept': 'Deins, bleibt',
    'You and ${0} both edited this text, in different places.': 'Du und ${0} habt verschiedene Stellen geändert.',
    'scoped.preset_update.update_to': 'Auf ${0} umsteigen',
    'scoped.preset_update.what_it_brings': 'Was ${0} bringt',
    'scoped.preset_update.moved': 'Verschoben',
    'scoped.count.preset_prompts_updated_one': '${0} Prompt geändert',
    'scoped.count.preset_prompts_updated_other': '${0} Prompts geändert',
    // Avatars
    'Could not upload avatar: ${0}': 'Das Bild wurde nicht hochgeladen: ${0}',
    'The server could not be reached.': 'Der Server ist nicht erreichbar.',
};

test.beforeEach(() => test.setTimeout(240000));

async function openIn(app, language, dictionary, options = {}) {
    const account = await app.account({ seedConversation: false, ...options });
    await account.context.addInitScript(value => globalThis.localStorage.setItem('language', value), language);
    await account.context.route(new RegExp(`/locales/neconyan/${language}\\.json(?:\\?|$)`), async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...dictionary } });
    });
    return account;
}
const openGerman = (app, options) => openIn(app, 'de-de', captions, options);

async function openPage(account, options = { workspace: false }, language = 'de-de') {
    const page = await account.open(options);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    // Proof that the page localiser is at work: an unmarked "Default" does become "Standard".
    await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.id = 'chats-sync-labs-probe';
        probe.textContent = 'Default';
        document.body.append(probe);
    });
    await expect(page.locator('#chats-sync-labs-probe')).toHaveText('Standard');
    return page;
}

async function openAccountData(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
    await page.locator('.sb-settings-tab-btn[data-tab="account-data"]').click();
}

// ---- Group chats ----

const WHISPERER = 'Whisper: Mira';

/** Members answer in roster order, so Kit is next. Pip is muted. */
async function openGroup(app, dictionary = captions, { language = 'de-de', phone = true } = {}) {
    const account = await openIn(app, language, dictionary, { phone, activeConnection: true });
    const members = {};
    for (const name of ['Kit', WHISPERER, 'Pip']) {
        const response = await account.context.request.post('/api/characters/create', { headers: account.headers,
            data: { ch_name: name, description: `${name} drinks at the harbour.`, first_mes: `I am ${name}.` } });
        expect(response.ok()).toBe(true);
        members[name] = await response.text();
    }
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Group probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    const group = await account.post('/api/groups/create', { name: 'Harbour crew', members: Object.values(members),
        activation_strategy: 1, disabled_members: [members.Pip], roleplay: { account: stamp, operationKey: randomUUID() } });
    const page = await openPage(account, undefined, language);
    await openSceneGroup(page, group);
    const face = name => page.locator(`#group_speaker_controls .group_speaker_avatar[data-avatar=${JSON.stringify(members[name])}]`);
    return { page, members, face, strip: page.locator('#group_next_up'), card: page.locator('#group_member_card') };
}

test('one member next, a muted and an away member: strip, tag and spoken labels are German', async ({ app }) => {
    const { page, face, strip, card } = await openGroup(app);
    const tag = name => face(name).locator('.group_speaker_tag');
    await face(WHISPERER).click();
    await card.locator('[data-card-action="away"]').click();
    await expect.soft(tag(WHISPERER)).toHaveAttribute('data-label', 'Fort');
    await expect.soft(face(WHISPERER)).toHaveAttribute('aria-label', new RegExp(`^${WHISPERER}, gerade fort`));
    await expect.soft(tag('Pip')).toHaveAttribute('data-label', 'Stumm');
    await expect.soft(face('Pip')).toHaveAttribute('aria-label', 'Pip, stumm geschaltet');
    // Being away took the member out of the queue, so the roster decides again.
    await expect(face(WHISPERER)).toHaveAttribute('aria-pressed', 'false');
    await expect.soft(strip).toHaveText('Gleich: Kit');
    await expect.soft(tag('Kit')).toHaveAttribute('data-label', 'gleich');
    await expect.soft(face('Kit')).toHaveAttribute('aria-label', 'Kit, gleich dran');
    await face(WHISPERER).click({ modifiers: ['Shift'] });
    await expect.soft(strip).toHaveText(`${WHISPERER} ist fort`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
});

test('the queue, the member card and a whisper are German, and a member called "Whisper: Mira" keeps the name', async ({ app }) => {
    const { page, members, face, strip, card } = await openGroup(app);
    await face('Kit').click();
    await face(WHISPERER).click();
    await expect.soft(strip).toHaveText('Gleich: Kit +1');
    await expect.soft(face(WHISPERER)).toHaveAttribute('aria-label', `${WHISPERER}, Platz 2 in der Reihe`);
    await expect.soft(card.locator('.group_member_card_status')).toHaveText(/^Da · spricht als Nr\. 2 · /);
    await expect.soft(card.locator('#group_member_card_name')).toHaveText(WHISPERER);
    await card.locator('[data-card-action="close"]').click();
    await page.locator('#group_scene_open').click();
    // The recipient has chips on a phone; the list behind them carries the same choice.
    await page.locator('#group_scene_whisper').evaluate((select, avatar) => {
        select.value = avatar;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, members[WHISPERER]);
    await expect.soft(strip).toHaveText(`Geflüstert an ${WHISPERER}`);
    await expect.soft(page.locator('#group_scene_members .group_scene_member_name').nth(1)).toHaveText(WHISPERER);
});

/** The words of the card's four lower buttons that lack room. One missing pixel already shortens a word, which scrollWidth rounds away. */
const cutWords = card => card.locator('.group_member_card_tools .group_member_card_button > span').evaluateAll(spans => spans.map(span => {
    const words = document.createRange();
    words.selectNodeContents(span);
    return { text: span.textContent, missing: words.getBoundingClientRect().width - span.getBoundingClientRect().width };
}).filter(({ missing }) => missing > 0.5).map(({ text, missing }) => `${text}: ${missing.toFixed(1)} px`));

for (const { language, phone, viewport, action, before, after } of [
    { language: 'de-de', phone: false, viewport: { width: 1280, height: 900 }, action: 'away', before: 'Abwesend', after: 'Zurückholen' },
    { language: 'uk-ua', phone: true, viewport: { width: 360, height: 780 }, action: 'mute', before: 'Заглушити', after: 'Заглушено' },
]) {
    test(`member card at ${viewport.width}px in ${language}: the four lower buttons show their words whole, also with "${after}"`, async ({ app }) => {
        // The shipped captions, because the length of the words is the point. "Default" is only openPage's proof.
        const { page, face, card } = await openGroup(app, { 'Default': 'Standard' }, { language, phone });
        await page.setViewportSize(viewport);
        await face('Kit').click();
        const button = card.locator(`[data-card-action="${action}"]`);
        await expect(button).toHaveText(before);
        expect.soft(await cutWords(card)).toEqual([]);
        await button.click();
        await expect(button).toHaveText(after);
        expect.soft(await cutWords(card)).toEqual([]);
    });
}

test('on a phone the card of a queued member keeps every button inside and shows "Stummschalten" whole', async ({ app }) => {
    // The shipped German, because the length of its words is the point.
    const { page, face, card } = await openGroup(app, {});
    await page.setViewportSize({ width: 393, height: 852 });
    await face('Kit').click();
    await face(WHISPERER).click();
    await expect(card.locator('.group_member_card_hint')).toBeVisible();
    const mute = card.locator('[data-card-action="mute"] > span');
    await expect(mute).toHaveText('Stummschalten');
    const past = await card.evaluate(node => [...node.querySelectorAll('button')]
        .filter(button => button.getBoundingClientRect().right > node.getBoundingClientRect().right || button.getBoundingClientRect().left < node.getBoundingClientRect().left)
        .map(button => button.dataset.cardAction));
    expect.soft(past).toEqual([]);
    expect.soft(await cutWords(card)).toEqual([]);
});

// ---- Device sync and chat recovery ----

test('a language file that arrives late still leaves chat recovery and an open device sync drawer in German', async ({ app }) => {
    const account = await openGerman(app);
    const page = await openPage(account);
    await openAccountData(page);
    await page.locator('#nn-device-sync-drawer > .inline-drawer-header').click();
    await expect(page.locator('#nn-device-sync .nn-sync-note').first()).toBeVisible();
    await account.context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        await new Promise(resolve => setTimeout(resolve, 2000));
        await route.fallback();
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    await expect.soft(page.locator('#nn-device-sync .nn-sync-note').filter({ hasText: captions[everyMethodOff] })).toHaveCount(1);
    await expect.soft(page.locator('#sb-roleplay-recovery .sb-recovery-filter').filter({ hasText: 'Karten' })).toHaveCount(1);
});

test('chat recovery is still there after a start whose settings could not be read', async ({ app }) => {
    const account = await openGerman(app);
    await account.context.route('**/api/settings/get', route => route.fulfill({ status: 500, body: '' }));
    const page = await account.context.newPage();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#neconyan-startup-failure')).toBeVisible({ timeout: 60000 });
    await expect(page.locator('#sb-roleplay-recovery .sb-recovery-filter')).not.toHaveCount(0);
});

test('device sync shows a conflict, a failed transfer and the recovery button in German', async ({ app }) => {
    const account = await openGerman(app);
    const off = { enabled: false, configured: false };
    await account.context.route('**/api/device-sync/status', route => route.fulfill({ json: {
        categories: [], hasPassphrase: true, methods: { file: { enabled: true, configured: true }, webdav: off, gist: off, pairing: off }, grants: [],
        recoveryPending: true,
        lastResult: { ok: false, method: 'file', at: 1767323045000, error: 'The sync connection failed or timed out. Check the address and credentials, then retry manually.' },
        conflicts: [{ id: 'one', path: 'instruct/Missing.json', localHash: 'a', resolved: false, superseded: false }],
    } }));
    const page = await openPage(account);
    await openAccountData(page);
    await page.locator('#nn-device-sync-drawer > .inline-drawer-header').click();
    const sync = page.locator('#nn-device-sync');
    await expect(sync.locator('#nn-device-sync-ready')).toBeVisible();
    const conflict = sync.locator('.nn-sync-conflict');
    await expect.soft(conflict.locator('strong')).toHaveText('instruct/Missing.json');
    await expect.soft(conflict.locator('p')).toHaveText('Bitte prüfen');
    await expect.soft(sync.getByRole('heading', { name: 'Konflikte und aufbewahrte Kopien', exact: true })).toBeVisible();
    await expect.soft(sync.locator('.nn-sync-history p').first()).toHaveText(/^Verschlüsselte Datei · .+ · Die Verbindung ist gescheitert\.$/);
    // "Recover …" has a key of its own here: the plain sentence belongs to Catelier.
    await expect.soft(sync.locator('.nn-sync-history button')).toHaveText('Verschlüsselte Datei wiederherstellen');
});

async function openRecovery(account) {
    const page = await openPage(account);
    await openAccountData(page);
    await page.locator('#SillyTavernImportSection > .inline-drawer-toggle').click();
    const card = page.locator('#sb-roleplay-recovery');
    await expect(card).toBeVisible();
    return card;
}

test('chat recovery counts one and three files in German and leaves a chat called "Missing" as it is', async ({ app }) => {
    const account = await openGerman(app);
    let count = 1;
    await account.context.route('**/api/roleplay/recovery/review', route => route.fulfill({ json: {
        review: 'review', status: 'done', focus: null, counts: { tracked: count, candidates: count }, attention: [],
        candidates: Array.from({ length: count }, (_, index) => ({ id: `row-${index}`, kind: 'chat', change: 'edited', size: 2048,
            name: 'Missing', context: 'Default', path: `chats/Default/Missing${index || ''}.jsonl` })),
    } }));
    const card = await openRecovery(account);
    const start = card.locator('[data-recovery-action="review"]');
    const status = card.locator('.sb-recovery-review > .sb-recovery-status');
    await expect(start).toHaveText('Geänderte Dateien prüfen');
    await start.click();
    await expect.soft(status).toHaveText('Fertig. 1 Datei ist reparierbar.');
    await expect.soft(card.locator('.sb-recovery-summary')).toHaveText('1 geschützte Datei geprüft. 1 wurde außerhalb geändert.');
    const row = card.locator('.sb-recovery-row').first();
    await expect.soft(row.locator('.sb-recovery-chip')).toHaveText('Chat-Datei');
    await expect.soft(row.locator('.sb-recovery-name')).toHaveText('Missing');
    await expect.soft(row.locator('.sb-recovery-context')).toHaveText('Default');
    count = 3;
    await start.click();
    await expect.soft(status).toHaveText('Fertig. 3 Dateien sind reparierbar.');
    await expect.soft(card.locator('.sb-recovery-summary')).toHaveText('3 geschützte Dateien geprüft. 3 wurden außerhalb geändert.');
});

test('the whole-library check is German line by line and keeps the file names', async ({ app }) => {
    const account = await openGerman(app);
    let skipped = 1;
    await account.context.route('**/api/roleplay/recovery/check', route => route.fulfill({ json: {
        counts: { chats: 3, characters: 5, groups: 1 }, pending: false, issues: [], canRepair: true,
        skipped: Array.from({ length: skipped }, (_, index) => ({ file: `chats/Large ${index}.jsonl`, reason: 'The file is larger than 100 MB.' })),
        warnings: [{ file: 'groups/Missing.json', reason: 'Missing chat file: Default' }],
        lastRepair: { repairedAt: '2026-01-02', backup: '/backups/Default' },
    } }));
    const card = await openRecovery(account);
    await card.locator('.sb-recovery-fallback-summary').click();
    const status = card.locator('.sb-recovery-fallback-status');
    const check = card.getByRole('button', { name: 'Übertragene Daten prüfen', exact: true });
    const lines = async expected => expect.soft(status).toHaveText(expected.join('\n'), { useInnerText: true });
    await check.click();
    await lines(['Chats: 3. Karten: 5. Gruppen: 1.', 'Diese Datei wird ausgelassen:', 'chats/Large 0.jsonl: Die Datei ist größer als 100 MB.',
        'groups/Missing.json: Chat-Datei fehlt: Default', 'Zuletzt repariert: 2026-01-02', 'Sicherung: /backups/Default']);
    skipped = 3;
    await check.click();
    await expect.soft(status).toContainText('Diese 3 Dateien werden ausgelassen:');
});

// ---- Labs ----

test('a refused and a failed distillation arrive in German, each with one full stop', async ({ app }) => {
    const account = await openGerman(app);
    await account.post('/api/worldinfo/edit', { name: 'Garden', data: { entries: {} } });
    const directory = path.join(app.dataRoot, 'default-user/chats', path.parse(account.avatar).name);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'garden.jsonl'), [
        { user_name: 'User', character_name: 'Durable Nova', chat_metadata: {} },
        { name: 'Durable Nova', is_user: false, mes: 'The moon garden grows roses.', send_date: 1700000000000 },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    let refuse = true;
    await account.context.route('**/api/labs/submit', route => refuse && route.request().postDataJSON()?.kind === 'distill'
        ? route.fulfill({ status: 400, json: { notAccepted: true, error: 'The openai prompt template this preset uses is missing.' } }) : route.fallback());
    // The provider's refusal makes the job fail; its text is exchanged for a sentence of the Labs themselves.
    await account.context.route(/\/api\/labs\/records\/[^/?]+$/, async route => {
        const response = await route.fetch();
        const record = await response.json();
        if (record.kind === 'distill' && record.error) record.error = tooSmall;
        await route.fulfill({ response, json: record });
    });
    app.provider.mode.reply = null;
    app.provider.mode.fail = true;
    const page = await openPage(account);
    await page.evaluate(async () => {
        await window.SillyTavern.getContext().getCharacters();
        void (await import('/scripts/extensions/third-party/Neconyan-Lorebook-Distiller/src/ui.js')).openDistiller(window.SillyTavern.getContext());
    });
    const lab = page.locator('.sbld-root');
    const [chat, connection, book] = [0, 1, 2].map(index => lab.locator('.sbld-controls select').nth(index));
    await expect(chat).toContainText('garden');
    await chat.selectOption({ label: 'Durable Nova - garden' });
    await connection.selectOption('durable');
    await book.selectOption('Garden');
    const status = lab.locator('.sbld-status');
    const distill = lab.getByRole('button', { name: 'Diesen Chat auswerten', exact: true });
    await distill.click();
    await expect.soft(status).toHaveText('Die Auswertung ging nicht hinaus: Die Vorlage für openai fehlt. Prüfe die Auswahl.');
    refuse = false;
    await distill.click();
    await expect(status).toContainText('Die Auswertung ist gescheitert: ', { timeout: 60000 });
    await lab.getByRole('button', { name: 'Letzte Anfrage prüfen', exact: true }).click();
    await expect(status).toHaveText('Letzte Auswertung: Der Kontext der Verbindung ist zu klein. Du kannst neu beginnen.');
});

test('Prompting Lab says in German that a reply is empty and leaves the same sentence of the model alone', async ({ app }) => {
    const account = await openGerman(app);
    app.provider.mode.reply = body => textReply(JSON.stringify(body.messages).includes('Say nothing') ? '' : 'The model returned an empty reply.');
    const page = await openPage(account);
    await page.evaluate(async () => {
        await window.SillyTavern.getContext().getCharacters();
        const { mountRuntimeUi } = await import('/scripts/extensions/third-party/Neconyan-Prompting-Lab/src/ui/runtime.js');
        mountRuntimeUi();
        document.getElementById('sbpl-menu-item').click();
    });
    await page.locator('#sbpl-tab-experiment').click();
    const lab = page.locator('.sbpl-experiment-tab');
    const prompts = lab.locator('.sbpl-prompt-field textarea');
    await prompts.nth(0).fill('Say nothing.');
    await prompts.nth(1).fill('Say the sentence.');
    await lab.locator('select:has(option[value="durable"])').first().selectOption('durable');
    await lab.getByRole('button', { name: 'Beide Antworten holen', exact: true }).click();
    const replies = lab.locator('.sbpl-ab-output .sbpl-ab-body');
    await expect(replies).toHaveCount(2, { timeout: 60000 });
    await expect.soft(replies.nth(0)).toHaveText('Das Modell hat nichts geantwortet.');
    await expect.soft(replies.nth(1)).toHaveText('The model returned an empty reply.');
});

// ---- Replies and messages ----

test('the question before a Conversation message is deleted reaches the browser window in German', async ({ app }) => {
    const account = await openGerman(app, { seedConversation: true });
    const page = await openPage(account, {});
    const asked = page.waitForEvent('dialog');
    const remove = page.locator('[data-sb-conversation-action="delete-message"]').first();
    await expect(remove).toHaveCount(1);
    const clicked = remove.evaluate(element => element.click());
    const dialog = await asked;
    expect(dialog.message()).toBe('Diese Nachricht löschen?');
    await dialog.dismiss();
    await clicked;
});

test('a Conversation rewrite without text shows a German notice', async ({ app }) => {
    const account = await openGerman(app, { seedConversation: true, settings: { prose_polisher: true } });
    await account.changeStore(store => {
        store.characters[account.threadKey].branches.main.messages?.push({ id: 'seed-reply', role: 'assistant', name: 'Durable Nova', mes: 'A plain reply.', timestamp: 1700000001000 });
    });
    app.provider.mode.reply = textReply('');
    const page = await openPage(account, {});
    const rewrite = page.locator('.sb-conversation-message-polish').first();
    await expect(rewrite).toHaveCount(1);
    await rewrite.evaluate(element => element.click());
    await expect(page.locator('#toast-container')).toContainText('Die Antwort wurde nicht umgeschrieben. Das Modell gab keinen Text zurück.', { timeout: 60000 });
});

test('a Roleplay reply whose chat changed meanwhile shows a German notice, also before a second sentence', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    // The two notices as the page makes them from the server's answer; a refused reply and one whose text was kept.
    const show = (error, state, kept) => page.evaluate(async ({ error, state, kept }) => {
        const { roleplayReplyNotice } = await import('/scripts/roleplay-reply-notice.js');
        const notice = roleplayReplyNotice(error, state, { kept });
        window.toastr.clear();
        window.toastr.error(notice.message, notice.title);
    }, { error, state, kept });
    const toast = page.locator('#toast-container .toast-message').last();
    await show({ message: chatSaved, code: 'ROLEPLAY_SOURCE_CHANGED' }, 'refused', false);
    await expect.soft(toast).toHaveText('Der Chat wurde inzwischen geändert. Versuche es noch einmal.');
    await show({ message: chatSaved }, 'conflict', true);
    await expect.soft(toast).toHaveText('Der Chat wurde inzwischen geändert. Versuche es noch einmal. Der bisherige Text steht im Chat.');
});

test('a persona picture that cannot be uploaded: both halves of the notice are German', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    await page.route('**/api/avatars/upload', route => route.abort('failed'), { times: 1 });
    await page.evaluate(async () => {
        const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
        await window.SillyTavern.getContext().executeSlashCommandsWithOptions(`/persona-create name="Elf" avatar="${pixel}" avatarPromptResize=false select=false`);
    });
    await expect(page.locator('#toast-container')).toContainText('Das Bild wurde nicht hochgeladen: Der Server ist nicht erreichbar.');
});

// ---- Preset update ----

test('the preset update dialog counts one and three changed prompts in German and keeps a prompt called "Moved"', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    const names = ['Moved', 'Setting', 'Yours'];
    const open = changed => page.evaluate(async ({ names, changed }) => {
        const { openPresetUpdateDialog } = await import('/scripts/preset-update-dialog.js');
        const preset = count => ({
            prompts: names.map((name, index) => ({ identifier: `prompt-${index}`, name, role: 'system', content: index < count ? `${name} text, new.` : `${name} text.` })),
            prompt_order: [{ character_id: 100001, order: names.map((_, index) => ({ identifier: `prompt-${index}`, enabled: true })) }],
        });
        void openPresetUpdateDialog({ sources: { base: preset(0), incoming: preset(changed), maps: {} }, mine: preset(0),
            origin: { family: 'test', version: '2.0' }, from: '1.0', incomingName: 'Sample 2.0', suggestedName: 'Sample 2.0 (mine)', isNameTaken: () => false,
            saveCopy: async () => ({ error: 'failed' }) });
    }, { names, changed });
    const dialog = page.locator('dialog.popup[open]', { has: page.locator('.nn-preset-update') });
    for (const [count, line, kept] of [[1, '1 Prompt geändert.', 'Moved'], [3, '3 Prompts geändert.', 'Moved, Setting, Yours']]) {
        await open(count);
        await expect.soft(dialog.locator('h3')).toHaveText('Auf Sample 2.0 umsteigen');
        await expect.soft(dialog.locator('.nn-preset-update-summary li').first()).toHaveText(`Neu in 2.0${line}`);
        const brings = dialog.locator('.nn-preset-update-drawer').first();
        await expect.soft(brings.locator('.nn-preset-update-drawer-head')).toHaveText('Was 2.0 bringt');
        await expect.soft(brings.locator('.nn-preset-update-fact').first().locator('b')).toHaveText('Geändert');
        await expect.soft(brings.locator('.nn-preset-update-fact').first().locator('span')).toHaveText(kept);
        await dialog.locator('.popup-button-cancel').click();
        await expect(dialog).toHaveCount(0);
    }
});

const presetOf = (...prompts) => ({ prompts: prompts.map(prompt => ({ role: 'system', ...prompt })),
    prompt_order: [{ character_id: 100001, order: prompts.map(({ identifier }) => ({ identifier, enabled: true })) }] });

async function openUpdate(page, base, mine, incoming) {
    await page.evaluate(async ({ base, mine, incoming }) => {
        const { openPresetUpdateDialog } = await import('/scripts/preset-update-dialog.js');
        void openPresetUpdateDialog({ sources: { base, incoming, maps: {} }, mine, origin: { family: 'test', version: '2.0' }, from: '1.0',
            incomingName: 'Sample 2.0', suggestedName: 'Sample 2.0 (mine)', isNameTaken: () => false, saveCopy: async () => ({ error: 'failed' }) });
    }, { base, mine, incoming });
    return page.locator('dialog.popup[open]', { has: page.locator('.nn-preset-update') });
}

test('the six titles of changed option sets are built in German around the names people chose', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    const dialog = await openUpdate(page, ...optionConflicts());
    await expect(dialog.locator('article.nn-preset-update-card h4')).toHaveText([
        'Gruppenname in Director', 'Name der Option „My fast“ in Director', 'Text der Option „My fast“ in Director',
        'Option „Slow“ in Director', 'Art der Gruppe „Mood“ in Director', 'Gruppe „Extras“ in Director',
    ]);
});

test('a line of counts is joined and closed with Japanese signs', async ({ app }) => {
    const account = await openIn(app, 'ja-jp', {
        'scoped.preset_update.join': '${0}、${1}', 'scoped.preset_update.end': '${0}。',
        'scoped.count.preset_prompts_updated_one': '変更${0}件', 'scoped.count.preset_prompts_updated_other': '変更${0}件',
        'scoped.count.preset_added_one': '追加${0}件', 'scoped.count.preset_added_other': '追加${0}件',
    });
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja-jp');
    const old = { identifier: 'a', name: 'A', content: 'Old.' };
    const dialog = await openUpdate(page, presetOf(old), presetOf(old), presetOf({ ...old, content: 'New.' }, { identifier: 'b', name: 'B', content: 'More.' }));
    await expect(dialog.locator('.nn-preset-update-summary li').first().locator('span')).toHaveText('変更1件、追加1件。');
});

test('a German answer of Miso keeps its capital inside the sentence', async ({ app }) => {
    const page = await openPage(await openGerman(app));
    await page.evaluate(async () => {
        const { openNewPresetDialog } = await import('/scripts/new-preset-dialog.js');
        void openNewPresetDialog({ isNameTaken: () => false, createPreset: async () => ({ error: 'failed' }) });
    });
    const dialog = page.locator('dialog.popup[open]', { has: page.locator('.nn-new-preset') });
    await dialog.getByRole('button', { name: 'Hilf mir', exact: true }).click();
    await expect(dialog.locator('.nn-new-preset-summary')).toHaveText('Miso nimmt: Rollenspiel, 500 Token, Kreativität 1.0.');
});
