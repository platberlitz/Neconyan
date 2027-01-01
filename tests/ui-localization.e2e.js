/* global window, document, globalThis, localStorage, Element */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { assembleLocaleData } from '../public/scripts/locale-assembly.js';
import { createSceneGroup, openSceneGroup, readSceneChat, sendSceneMessage, textReply } from './group-chat-fixture.js';
import { test as durableTest } from './neconyan-conversation-durable-fixture.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const COLLIDING_NAMES = ['Adventure', 'Prose', 'No one', 'Your pal', 'your pal', 'Waiting for you', 'Work in progress'];

async function openGermanNameGroup(app, names, settings = {}) {
    const account = await app.account({ activeConnection: true, configureSettings(saved) {
        saved.power_user.auto_swipe = false;
        saved.power_user.auto_continue = { enabled: false };
    } });
    const held = JSON.parse(await readFile(new URL('./fixtures/group-name-collisions-de.json', import.meta.url), 'utf8'));
    await account.context.addInitScript(() => localStorage.setItem('language', 'de-de'));
    await account.context.route(/\/locales\/(?:neconyan\/)?de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        const dictionary = await response.json();
        delete dictionary['Whisper to ${0}'];
        if (new URL(route.request().url()).pathname.includes('/neconyan/')) {
            Object.assign(dictionary, held, { '${0}: speak next / now': '${0}: als Nächstes sprechen' });
        }
        await route.fulfill({ response, json: dictionary });
    });
    const avatars = [];
    for (const [index, name] of names.entries()) {
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
            data: { ch_name: name, file_name: `localisation-member-${index}`, description: `A group member named ${name}.`, first_mes: `Hello from ${name}.` } });
        expect(created.ok()).toBe(true);
        avatars.push(await created.text());
    }
    const group = await createSceneGroup(account, { members: avatars, ...settings });
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        await window.NeconyanShell.activateMode('roleplay');
        window.NeconyanShell.closeWorkspace();
        window.toastr.clear();
    }, account.avatar);
    await openSceneGroup(page, group);
    return { page, avatars, held };
}

const avatarSelector = avatar => `[data-avatar=${JSON.stringify(avatar)}]`;
const replyAsWorkInProgress = body => String(body?.messages?.[0]?.content).includes('You direct a group roleplay scene')
    ? textReply('{"speakers":["Work in progress"]}')
    : textReply('There is a door behind the painting.');

async function waitForNameLocalisation(page) {
    // The live observer has to process new content in the same document as the app's controls.
    const control = page.locator('#group-name-localisation-control');
    await page.evaluate(() => {
        const previous = document.getElementById('group-name-localisation-control');
        previous?.remove();
        const label = document.createElement('span');
        label.hidden = true;
        label.id = 'group-name-localisation-control';
        label.textContent = 'Work in progress';
        document.body.append(label);
    });
    await expect(control).toHaveText('Work läuft');
}

async function openGermanSlashHelp(app) {
    const account = await app.account({ activeConnection: true, configureSettings(saved) {
        saved.power_user.stscript = { ...saved.power_user.stscript, matching: 'strict' };
    } });
    await account.context.addInitScript(() => localStorage.setItem('language', 'de-de'));
    await account.context.route(/\/locales\/neconyan\/de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        const dictionary = await response.json();
        Object.assign(dictionary, {
            personality: 'Persönlichkeit', string: 'Zeichenfolge', Zeichenfolge: 'Zweite Übersetzung',
            void: 'Ohne Rückgabe', 'any number': 'Beliebige Zahl', x: 'Buchstabe',
            '/typed-x': 'Übersetzter Befehl', '/syntax-alias': 'Übersetzter Alias',
            '{{description}}': 'Übersetztes Makro', 'characters/...': 'Zeichenpfad',
        });
        await route.fulfill({ response, json: dictionary });
    });
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    const wizard = page.locator('#qig-setup-wizard');
    await page.addLocatorHandler(wizard, async () => wizard.locator('.popup-button-cancel, .popup-button-ok').first().click());
    return page;
}

async function registerHelpExample() {
    const { SlashCommand } = await import('/scripts/slash-commands/SlashCommand.js');
    const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
    const { SlashCommandArgument, SlashCommandNamedArgument } = await import('/scripts/slash-commands/SlashCommandArgument.js');
    const { SlashCommandEnumValue } = await import('/scripts/slash-commands/SlashCommandEnumValue.js');
    const { t } = await import('/scripts/i18n.js');
    const hint = new SlashCommandEnumValue('any number', null, 'number', '#', () => true, input => input);
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'typed-x', aliases: ['syntax-alias'], callback: () => '', helpString: t`The name of the character`,
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'description', isRequired: true, defaultValue: 'name' }),
            SlashCommandNamedArgument.fromProps({ name: 'personality', enumList: ['string', hint] }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ enumList: ['description', hint], defaultValue: 'personality' }),
            SlashCommandArgument.fromProps({ typeList: ['string'] }),
        ],
    }));
}

async function mountHelpOptions() {
    const { MacroAutoCompleteOption } = await import('/scripts/autocomplete/MacroAutoCompleteOption.js');
    const { SlashCommandQuickReplyAutoCompleteOption } = await import('/scripts/slash-commands/SlashCommandQuickReplyAutoCompleteOption.js');
    const { SlashCommandVariableAutoCompleteOption } = await import('/scripts/slash-commands/SlashCommandVariableAutoCompleteOption.js');
    const { VariableNameAutoCompleteOption, VariableValueContextAutoCompleteOption, VariableOperatorDefinitions }
        = await import('/scripts/autocomplete/EnhancedMacroAutoCompleteOption.js');
    const { SlashCommandEnumAutoCompleteOption } = await import('/scripts/slash-commands/SlashCommandEnumAutoCompleteOption.js');
    const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
    const { SlashCommandEnumValue } = await import('/scripts/slash-commands/SlashCommandEnumValue.js');
    const command = SlashCommandParser.commands['typed-x'];
    const folderValue = SlashCommandParser.commands['char-create'].namedArgumentList
        .find(arg => arg.name === 'avatar').enumList.find(entry => entry.value === 'characters/...');
    let callbackCalls = 0;
    const overrideValue = new SlashCommandEnumValue('description', null, 'qr', 'QR', null, () => {
        callbackCalls++;
        return '42';
    }, true);
    const hint = SlashCommandEnumAutoCompleteOption.from(command, command.namedArgumentList[1].enumList[1]);
    const folder = SlashCommandEnumAutoCompleteOption.from(command, folderValue);
    const override = SlashCommandEnumAutoCompleteOption.from(command, overrideValue);
    const root = document.createElement('section');
    root.id = 'slash-option-examples';
    for (const [id, option, showDetails] of [
        ['hint', hint], ['folder', folder], ['override', override],
        ['macro', new MacroAutoCompleteOption('description', '{{description}}', 'description'), true],
        ['reply', new SlashCommandQuickReplyAutoCompleteOption('description'), true],
        ['variable', new SlashCommandVariableAutoCompleteOption('description'), true],
        ['local', new VariableNameAutoCompleteOption('description', 'local'), true],
        ['global', new VariableNameAutoCompleteOption('description', 'global', true), true],
        ['value', new VariableValueContextAutoCompleteOption(VariableOperatorDefinitions.get('='))],
    ]) {
        const example = document.createElement('div');
        example.dataset.example = id;
        example.append(option.renderItem());
        if (showDetails) {
            const details = document.createElement('div');
            details.className = 'option-details';
            details.append(option.renderDetails());
            example.append(details);
        }
        root.append(example);
    }
    document.body.append(root);
    return {
        renderCalls: callbackCalls, hint: [hint.isSelectable, hint.valueProvider('17')],
        folder: [folder.isSelectable, folder.valueProvider('char')],
        override: [override.isSelectable, override.valueProvider('desc')],
    };
}

durableTest.describe('Slash command help localisation', () => {
    const test = durableTest;
    // eslint-disable-next-line playwright/no-skipped-test -- This fixture requires an owned disposable server.
    test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');

    test('slash help keeps typed syntax through the German observer', async ({ app }) => {
        test.setTimeout(180000);
        const page = await openGermanSlashHelp(app);
        const input = page.locator('#send_textarea');
        const suggestions = page.locator('body > .autoComplete-wrap');
        const card = page.locator('body > .autoComplete-detailsWrap .autoComplete-details');
        // Once the control has translated, keep individual spelling failures quick to report.
        const observed = { timeout: 1000 };
        const waitForObserver = async () => {
            await page.evaluate(() => {
                document.getElementById('slash-help-localisation-control')?.remove();
                const caption = document.createElement('span');
                caption.id = 'slash-help-localisation-control';
                caption.hidden = true;
                caption.textContent = 'description';
                document.body.append(caption);
            });
            await expect(page.locator('#slash-help-localisation-control')).toHaveText('Beschreibung');
        };
        await input.fill('/char-creat');
        await expect(suggestions.locator('li[data-name="char-create"]')).toBeVisible();
        await suggestions.locator('.nn-ac-details-toggle').click();
        await expect(card).toBeVisible();
        await waitForObserver();
        const firstNames = (await card.locator('.argument-name').allTextContents()).slice(0, 4);
        expect(firstNames).toHaveLength(4);
        expect.soft(firstNames).toEqual(['name', 'description', 'firstMessage', 'personality']);
        await expect.soft(card.locator('.argument-name').first()).toHaveAttribute('title', 'Benanntes Argument - Name', observed);
        await expect.soft(card.locator('.argument-description').first()).toHaveText('Der Name des Charakters', observed);
        await expect.soft(card.locator('.returns')).toHaveText('der Avatar-Schlüssel (eindeutige Kennung) des erstellten Charakters', observed);
        await input.press('Escape');

        await input.fill('/char-create na');
        const nameOption = suggestions.locator('li[data-name="name="]');
        await expect(nameOption).toBeVisible();
        await waitForObserver();
        await expect.soft(nameOption.locator('.name')).toHaveText('name=', observed);
        await input.press('Tab');
        await expect(input).toHaveValue('/char-create name=');

        // One command puts the same spellings in typed and descriptive roles on every help surface.
        await page.evaluate(registerHelpExample);
        const checkTokens = async (container, selector, expected) => {
            const texts = await container.locator(selector).allTextContents();
            expect(texts, selector).toHaveLength(expected.length);
            expect.soft(texts, selector).toEqual(expected);
        };
        const checkSignature = async container => {
            await expect(container).toBeVisible();
            await waitForObserver();
            await checkTokens(container, '.name', ['/typed-x']);
            await checkTokens(container, '.argument-name', ['description', 'personality']);
            await checkTokens(container, '.namedArgument .argument-type', ['Zeichenfolge']);
            await checkTokens(container, '.unnamedArgument .argument-type', ['Zeichenfolge']);
            await checkTokens(container, '.namedArgument .argument-enum', ['string', 'Beliebige Zahl']);
            await checkTokens(container, '.unnamedArgument .argument-enum', ['description', 'Beliebige Zahl']);
            await checkTokens(container, '.returns', ['Ohne Rückgabe']);
            await checkTokens(container, '.help', ['Der Name des Charakters']);
        };
        const checkDetails = async container => {
            await checkSignature(container);
            await checkTokens(container, '.argument-default', ['name', 'personality']);
            await checkTokens(container, '.alias', ['/syntax-alias']);
            await expect.soft(container.locator('.argument-name').first()).toHaveAttribute('title', 'Benanntes Argument - Name', observed);
            await expect.soft(container.locator('.argument-default').first()).toHaveAttribute('title', 'Standardwert', observed);
        };
        await input.fill('/typed-');
        const commandRow = suggestions.locator('li[data-name="typed-x"]');
        await checkSignature(commandRow);
        await suggestions.locator('.nn-ac-details-toggle').click();
        await checkDetails(card);
        await input.press('Escape');

        await input.fill('/description');
        const blank = suggestions.locator('li.blank');
        await expect(blank).toBeVisible();
        await waitForObserver();
        await expect.soft(blank).toHaveText('Keine passenden Slash-Befehle für "/description"', observed);

        // /send appends an ordinary user message without requesting a model reply.
        const submit = async text => {
            await input.fill(text);
            await input.blur();
            await page.locator('#send_but').click();
        };
        await submit('/send description');
        const userText = page.locator('#chat .mes[is_user="true"] .mes_text').last();
        await expect(userText).toHaveText('description');
        await submit('/help slash');
        const browser = page.locator('#chat .slashCommandBrowser').last();
        const filter = browser.locator('.searchInput');
        await filter.fill('"typed-x"');
        await filter.blur();
        // The chat browser clones the same cached templates the composer already used.
        const chatRow = browser.locator('li[data-name="typed-x"]');
        await checkSignature(chatRow);
        await chatRow.click();
        await checkDetails(browser.locator('.autoComplete-details'));
        await expect(userText).toHaveText('description');

        // Mount representative options in the live document so the same observer sees their
        // split list labels, full detail names, human descriptions and variable message frame.
        const completion = await page.evaluate(mountHelpOptions);
        expect(completion).toEqual({ renderCalls: 0, hint: [false, '17'], folder: [false, 'characters/'], override: [true, '42'] });
        await waitForObserver();
        const examples = page.locator('#slash-option-examples');
        const example = key => examples.locator(`[data-example="${key}"]`);
        for (const [key, expected] of [
            ['hint', 'Beliebige Zahl'], ['folder', 'characters/...'], ['override', 'description'],
            ['macro', '{{description}}'], ['reply', 'description'], ['variable', 'description'], ['value', '<Wert>'],
        ]) {
            const name = example(key).locator('li .name');
            await expect.soft(name, key).toHaveText(expected, observed);
            expect.soft(await name.locator(':scope > span').allTextContents(), key).toEqual([...expected]);
        }
        await checkTokens(example('macro'), '.option-details .name', ['{{description}}']);
        await checkTokens(example('macro'), '.option-details .help', ['Beschreibung']);
        await checkTokens(example('reply'), '.option-details .name', ['description']);
        await checkTokens(example('variable'), '.option-details .name', ['description']);
        await checkTokens(example('variable'), '.option-details .help', ['bereichsbezogene Variable']);
        await expect.soft(example('value').locator('li')).toHaveAttribute('data-name', 'value', observed);
        await expect.soft(example('local').locator('.option-details p').first())
            .toHaveText('Liest oder ändert die lokale Variable „description“. Lokale Variablen gelten nur für den aktuellen Chat.', observed);
        await expect.soft(example('global').locator('.option-details p').first())
            .toHaveText('Erstellt eine neue globale Variable namens „description“. Globale Variablen werden über alle Chats hinweg geteilt.', observed);
    });
});

durableTest.describe('Group name localisation', () => {
    const test = durableTest;
    // eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
    test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');

    test('M140 preserves authored group names through the German observer, redraw and Scene Director', async ({ app }) => {
        test.setTimeout(240000);
        const { page, avatars, held } = await openGermanNameGroup(app, COLLIDING_NAMES, {
            activation_strategy: 4, director_profile: 'durable', director_timeout: 2,
        });
        const workAvatar = avatars.at(-1);
        const popup = page.locator('dialog.popup[open]').last();
        const speaker = avatar => page.locator(`.group_speaker_avatar${avatarSelector(avatar)}`);
        const roster = avatar => page.locator(`.group_scene_member${avatarSelector(avatar)}`);
        const whisper = page.locator('#group_scene_whisper');
        const whisperOption = whisper.locator(`option[value=${JSON.stringify(workAvatar)}]`);
        const nextUp = page.locator('#group_next_up');
        const status = page.locator('#group_scene_director_status');
        const scene = page.locator('#group_scene_open');
        const regenerate = popup.locator('.popup-controls [data-result="6"] > span');
        const closePopup = async () => {
            await popup.locator('.popup-button-cancel').click();
            await expect(popup).toBeHidden();
        };
        const checkRosterAndSpeakers = async () => {
            await waitForNameLocalisation(page);
            for (const [index, avatar] of avatars.entries()) {
                await expect(speaker(avatar).locator('span')).toHaveText(COLLIDING_NAMES[index]);
                await expect(roster(avatar).locator('.group_scene_member_name')).toHaveText(COLLIDING_NAMES[index]);
            }
        };
        const checkHearingEditor = async () => {
            await expect(popup.locator('.group_heard_editor')).toBeVisible();
            await waitForNameLocalisation(page);
            for (const [index, avatar] of avatars.entries()) {
                await expect(popup.locator(`.group_heard_member${avatarSelector(avatar)} .group_heard_member_name`)).toHaveText(COLLIDING_NAMES[index]);
            }
            const departed = popup.locator('.group_heard_member[data-avatar="Your pal.webp"]');
            await expect(departed.locator('.group_heard_member_name')).toHaveText('Your pal');
            await expect(departed.locator('.group_scene_member_tag')).toHaveText(held['Left the group']);
            await expect(popup.locator(`.group_heard_member${avatarSelector(avatars[0])} .group_scene_member_tag`)).toHaveText(held['Sees everything']);
            await expect(popup.locator('[data-heard-none]')).toHaveText(held['No one']);
            await closePopup();
        };

        await scene.click();
        // Change memory to make the sibling roster and hearing tags visible on rendered buttons.
        await page.evaluate(async ([adventure, prose]) => {
            const { changeGroupScene } = await import('/scripts/group-chat-scene-ui.js');
            await changeGroupScene({ sees_all: [adventure], with_group: [prose] });
        }, avatars);
        await checkRosterAndSpeakers();
        await expect(roster(avatars[0]).locator('.group_scene_member_tag')).toHaveText(held['Sees everything']);
        await expect(roster(avatars[1]).locator('.group_scene_member_tag')).toHaveText(held['With the group']);
        await expect(whisper.locator('option[value=""]')).toHaveText('An alle');
        await expect(whisperOption).toHaveText('Whisper to Work in progress');
        await expect(speaker(workAvatar)).toHaveAttribute('title', 'Work in progress: als Nächstes sprechen');
        await expect(status).not.toHaveAttribute('data-i18n-ignore');

        for (const [index, avatar] of avatars.entries()) {
            await speaker(avatar).click({ button: 'right' });
            await expect(popup.locator('.group-speaker-menu h3')).toBeVisible();
            await waitForNameLocalisation(page);
            await expect(popup.locator('.group-speaker-menu h3')).toHaveText(COLLIDING_NAMES[index]);
            await expect(popup.locator('[data-memory="heard"]')).toHaveText(held['What they heard']);
            await expect(regenerate).toHaveText(`Letzte Antwort als ${COLLIDING_NAMES[index]} neu generieren`);
            await closePopup();
        }

        const greeting = await page.evaluate(async members => {
            const { chat } = await import('/script.js');
            const index = chat.findIndex(message => !message.is_system);
            // The saved audience can include a departed member whose card no longer exists.
            chat[index].extra.group_scene = { present: [...members, 'Your pal.webp'], everyone: false };
            return index;
        }, avatars);
        const greetingRow = page.locator(`#chat .mes[mesid="${greeting}"]`);
        for (let attempt = 0; attempt < 2; attempt++) {
            await greetingRow.locator('.extraMesButtonsHint').click();
            await greetingRow.locator('.mes_heard').click();
            await checkHearingEditor();
        }

        await whisper.selectOption(workAvatar);
        await waitForNameLocalisation(page);
        await expect(nextUp).toHaveText('Whisper to Work in progress');
        await page.evaluate(async () => {
            const { addLocaleData } = await import('/scripts/i18n.js');
            addLocaleData('de-de', { 'Whisper to ${0}': 'Flüstern an ${0}' });
            (await import('/scripts/group-chats.js')).updateGroupSpeakerControls();
        });
        await checkRosterAndSpeakers();
        await expect(whisperOption).toHaveText('Flüstern an Work in progress');
        await expect(nextUp).toHaveText('Flüstern an Work in progress');
        await whisper.selectOption('');
        await roster(workAvatar).click();
        await expect(speaker(workAvatar)).toHaveClass(/\bis-away\b/);
        await roster(workAvatar).click();
        await checkRosterAndSpeakers();

        await speaker(workAvatar).click();
        await waitForNameLocalisation(page);
        await expect(nextUp).toHaveText('Als Nächstes: Work in progress');
        await expect(speaker(workAvatar)).toHaveAttribute('title', 'Als Nächstes: Work in progress');
        await speaker(workAvatar).click();
        await expect(nextUp).not.toHaveAttribute('data-i18n-ignore');

        app.provider.mode.reply = replyAsWorkInProgress;
        await sendSceneMessage(page, 'What is behind that painting?');
        await expect.poll(async () => (await readSceneChat(page)).at(-1), { timeout: 30000 })
            .toMatchObject({ name: 'Work in progress', original_avatar: workAvatar, mes: 'There is a door behind the painting.' });
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating)).toBe(false);
        await checkRosterAndSpeakers();
        await expect(nextUp).toHaveText('Regisseur hat gewählt: Work in progress');
        await expect(status).toHaveText('Letzte Runde: Der Szenenregisseur hat Work in progress gewählt');
        await expect(status).toHaveAttribute('data-i18n-ignore', '');
        await expect(speaker(workAvatar)).toHaveAttribute('title', 'Als Nächstes: Work in progress');

        app.provider.mode.reply = () => textReply('{"speakers":[]}');
        await sendSceneMessage(page, 'What should we do now?');
        await expect(nextUp).toHaveText(held['Waiting for you']);
        await expect(nextUp).not.toHaveAttribute('data-i18n-ignore');
        await expect(status).not.toHaveAttribute('data-i18n-ignore');
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating)).toBe(false);

        app.provider.mode.reply = () => textReply('A fallback reply.');
        app.provider.mode.hold = 'unused-named-model';
        try {
            await sendSceneMessage(page, 'Is the door locked?');
            await expect(status).toHaveText(held['scoped.count.scene_director_last_timeout_other'].replace('${0}', '2'), { timeout: 15000 });
            await waitForNameLocalisation(page);
            await expect(status).toHaveAttribute('data-i18n-ignore', '');
            await expect(nextUp).not.toHaveAttribute('data-i18n-ignore');
            await expect.poll(async () => (await readSceneChat(page)).at(-1)?.mes, { timeout: 30000 }).toBe('A fallback reply.');
        } finally {
            await app.release();
        }
    });

    test('M140 protects names in the Guided Response Roleplay fallback while localising its captions', async ({ app }) => {
        test.setTimeout(120000);
        const names = ['Adventure', 'Work in progress'];
        const { page, avatars } = await openGermanNameGroup(app, names);
        await page.locator('#send_textarea').fill('Check the painting for clues.');
        await page.evaluate(async () => {
            const { guidedResponse } = await import('/scripts/extensions/guided-generations/scripts/guidedResponse.js');
            void guidedResponse();
        });
        const popup = page.locator('dialog.popup[open]').last();
        const choices = popup.locator('.scrollable-buttons-container');
        await expect(choices).toBeVisible();
        await waitForNameLocalisation(page);
        await expect(choices.locator('..')).toContainText('Mitglied auswählen, das antworten soll');
        for (const [index, avatar] of avatars.entries()) {
            await expect(page.locator(`.group_speaker_avatar${avatarSelector(avatar)}`)).toHaveText(names[index]);
            await expect(choices.locator(`button[data-result="${index + 2}"]`)).toHaveText(names[index]);
        }
        await expect(popup.locator('.popup-button-ok')).toHaveText('Abbrechen');
        await popup.locator('.popup-button-ok').click();
        await expect(popup).toBeHidden();
        await expect(page.locator('#send_textarea')).toHaveValue('Check the painting for clues.');
    });
});

test('interface text is localised everywhere except user-authored content', async ({ page }) => {
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    await page.setContent(`
        <main id="root" title="Home">
            <h2>Recent chats</h2>
            <p>No recent chats</p>
            <span><strong>Connections</strong></span>
            <button aria-label="Home">Recent</button>
            <input placeholder="Recent">
            <p data-i18n="[title]Home">Recent</p>
            <p data-i18n="Home">Recent</p>
            <div id="chat"><div class="mes"><div class="ch_name">Recent</div><div class="mes_text"><p>Recent</p></div></div></div>
            <span class="characterName">Recent</span>
            <span id="persona_selected_name">Recent</span>
            <textarea placeholder="Recent">Recent</textarea>
            <pre>Recent</pre>
        </main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');
    const result = await page.evaluate(() => {
        const dictionary = { 'Recent chats': 'Letzte Chats', 'No recent chats': 'Keine Chats', Connections: 'Verbindungen', Recent: 'Neu', Home: 'Start' };
        window.localizeControls(document.getElementById('root'), dictionary);
        const text = selector => [...document.querySelectorAll(selector)].map(element => element.textContent.trim());
        return {
            heading: text('h2'),
            paragraphs: text('main > p'),
            strong: text('strong'),
            button: [document.querySelector('button').textContent, document.querySelector('button').getAttribute('aria-label')],
            rootTitle: document.getElementById('root').title,
            input: document.querySelector('input').placeholder,
            untouched: text('.ch_name, .mes_text p, .characterName, #persona_selected_name, textarea, pre'),
            textareaPlaceholder: document.querySelector('textarea').placeholder,
        };
    });
    expect(result).toEqual({
        heading: ['Letzte Chats'],
        paragraphs: ['Keine Chats', 'Neu', 'Recent'],
        strong: ['Verbindungen'],
        button: ['Neu', 'Start'],
        rootTitle: 'Start',
        input: 'Neu',
        untouched: ['Recent', 'Recent', 'Recent', 'Recent', 'Recent', 'Recent'],
        textareaPlaceholder: 'Neu',
    });
});

test('L10N-33: replay remembers each field without suppressing independent source collisions', async ({ page }) => {
    await openLocaliser(page, '<main id="root"><div id="items"></div><p id="identity">Identity</p><textarea id="macro">Network</textarea><pre id="raw">Network</pre></main>');
    const result = await page.evaluate(() => {
        const dictionary = {
            Network: 'Red', Red: 'Rojo', Notes: 'Note', Note: 'Nota',
            Posts: 'Post', Post: 'Pubblica', Profiles: 'Profile', Profile: 'Profil',
            Identity: 'Identity', 'Identity ${0}': 'Incorrect ${0}', 'New caption': 'Fresh caption',
        };
        const items = document.querySelector('#items');
        const add = label => {
            const button = document.createElement('button');
            button.textContent = label;
            button.setAttribute('title', label);
            button.setAttribute('aria-label', label);
            items.append(button);
            return button;
        };
        const captions = ['Network', 'Notes', 'Posts', 'Profiles'];
        const read = node => [node.textContent, node.title, node.getAttribute('aria-label')];
        const firstNodes = captions.map(add);
        window.localizeControls(items, dictionary);
        const first = firstNodes.map(read);
        // Move the existing translated nodes and add a second set of genuinely
        // new nodes whose raw captions equal the first set's translated values.
        for (const node of firstNodes) items.append(node);
        const independent = captions.map(label => add(dictionary[label]));
        window.localizeControls(document.body, dictionary);
        const replayed = firstNodes.map(read);
        const rawMatches = independent.map(read);
        const changed = firstNodes[0];
        changed.firstChild.data = 'New caption';
        changed.title = 'New caption';
        window.localizeControls(document.body, dictionary);
        return {
            first, replayed, rawMatches, changed: read(changed),
            identity: document.getElementById('identity').textContent,
            textarea: document.getElementById('macro').value,
            raw: document.getElementById('raw').textContent,
        };
    });
    const triples = captions => captions.map(caption => [caption, caption, caption]);
    expect(result).toEqual({
        first: triples(['Red', 'Note', 'Post', 'Profile']),
        replayed: triples(['Red', 'Note', 'Post', 'Profile']),
        rawMatches: triples(['Rojo', 'Nota', 'Pubblica', 'Profil']),
        changed: ['Fresh caption', 'Fresh caption', 'Red'],
        identity: 'Identity', textarea: 'Network', raw: 'Network',
    });
});

for (const [lang, expected] of [['pt-br', 'Abrir Personas'], ['de-de', 'Personas öffnen']]) {
    test(`L10N-33: Open Personas keeps its ordinary title fallback on replay (${lang})`, async ({ page }) => {
        await page.addInitScript(locale => localStorage.setItem('language', locale), lang);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
        const button = page.locator('#an_open_persona_management');
        await expect(button).toHaveAttribute('title', expected);
        await button.evaluate(async element => {
            const { applyLocale } = await import('/scripts/i18n.js');
            applyLocale(document);
            const parent = element.parentElement;
            element.remove();
            parent.append(element);
        });
        await expect(button).toHaveAttribute('title', expected);
    });
}

test('L10N-33: serialized templates retain translated fields and explicit attribute fallbacks', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('language', 'vi-vn'));
    await page.route('**/scripts/templates/localization-replay-fixture.html', route => route.fulfill({
        contentType: 'text/html',
        body: `<section>
            <p data-replay-text>Fixture Allow</p>
            <p data-replay-original>Cho phép</p>
            <button data-replay-explicit title="Fixture fallback" aria-label="Fixture fallback"
                data-i18n="[title]fixture.explicit;[aria-label]fixture.identity"></button>
            <input title="Fixture fallback" aria-label="Fixture fallback" placeholder="Fixture fallback"
                data-i18n="[title]scoped.fixture.missing;[aria-label]scoped.fixture.empty;[placeholder]fixture.ordinary.missing">
        </section>`,
    }));
    await page.route('**/scripts/templates/localization-replay-outer.html', route => route.fulfill({
        contentType: 'text/html',
        body: '<article>{{{inner}}}<aside data-i18n-ignore>{{{protectedInner}}}</aside></article>',
    }));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('lang', 'vi-vn');
    await expect(page.locator('option[data-i18n="Allow"]')).toHaveText('Chấp thuận');
    const detached = await page.evaluate(async () => {
        const { addLocaleData } = await import('/scripts/i18n.js');
        const { renderTemplateAsync } = await import('/scripts/templates.js');
        addLocaleData('vi-vn', {
            'Fixture Allow': 'Cho phép',
            'Cho phép': 'Ủy quyền',
            'Fixture fallback': 'Fixture match',
            'fixture.explicit': 'Cho phép',
            'fixture.identity': 'fixture.identity',
            'scoped.fixture.empty': '',
        });
        const inner = await renderTemplateAsync('localization-replay-fixture');
        const outer = await renderTemplateAsync('localization-replay-outer', { inner });
        const message = await renderTemplateAsync('localization-replay-outer', { inner, protectedInner: inner }, true, 'message');
        const root = document.createElement('div');
        root.id = 'locale-replay-fixture';
        root.innerHTML = outer;
        const detachedText = root.querySelector('[data-replay-text]').textContent;
        document.body.append(root);
        return { detachedText, message };
    });
    expect(detached.detachedText).toBe('Cho phép');
    expect(detached.message).toContain('Cho phép');
    expect(detached.message).not.toMatch(/data-i18n-rendered|i18n-rendered:/);
    const scope = page.locator('#locale-replay-fixture');
    await expect(scope.locator('[data-replay-text]')).toHaveText('Cho phép');
    await expect(scope.locator('[data-replay-original]')).toHaveText('Ủy quyền');
    await expect(scope.locator('[data-replay-explicit]')).toHaveAttribute('title', 'Cho phép');
    await expect(scope.locator('[data-replay-explicit]')).toHaveAttribute('aria-label', 'fixture.identity');
    await expect(scope.locator('input')).toHaveAttribute('title', 'Fixture fallback');
    await expect(scope.locator('input')).toHaveAttribute('aria-label', '');
    await expect(scope.locator('input')).toHaveAttribute('placeholder', 'Fixture match');
    await scope.evaluate(async () => (await import('/scripts/i18n.js')).applyLocale(document));
    await expect(scope.locator('[data-replay-text]')).toHaveText('Cho phép');
    await expect(scope.locator('[data-replay-explicit]')).toHaveAttribute('title', 'Cho phép');
    await expect(scope.locator('input')).toHaveAttribute('title', 'Fixture fallback');
});

test('regex script names, chat names and group member names stay as the user wrote them', async ({ page }) => {
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    await page.setContent(`
        <main id="root">
            <div class="regex_script_name" title="Close the door">Close the door</div>
            <span class="chat_name">Home</span>
            <label><input type="checkbox"><span class="sb-conversation-group-member-name">Open Sesame</span></label>
            <p>Home</p>
        </main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');
    const result = await page.evaluate(() => {
        window.localizeControls(document.getElementById('root'), { 'Close ${0}': 'Fechar ${0}', 'Open ${0}': 'Abrir ${0}', Home: 'Início' });
        const script = document.querySelector('.regex_script_name');
        return [script.textContent, script.title, ...['.chat_name', '.sb-conversation-group-member-name', 'p'].map(selector => document.querySelector(selector).textContent)];
    });
    expect(result).toEqual(['Close the door', 'Close the door', 'Home', 'Open Sesame', 'Início']);
});

test('captions filled in before the locale loaded still match their template keys', async ({ page }) => {
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    await page.setContent(`
        <main id="root">
            <button id="quick" title="Quick access: Agents" aria-label="Quick access: Agents">Agents</button>
            <p id="step">Step 2 of 9</p>
            <p id="active">Roleplay is active</p>
            <p id="loose">Nori</p>
        </main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');
    const result = await page.evaluate(() => {
        const dictionary = {
            'Quick access: ${0}': 'Schnellzugriff: ${0}',
            'Step ${0} of ${1}': '${1} Schritte, Schritt ${0}',
            '${0} is active': '${0} ist aktiv',
            '${0} ${1}': 'ignored',
        };
        window.localizeControls(document.getElementById('root'), dictionary);
        const quick = document.getElementById('quick');
        return [quick.title, quick.getAttribute('aria-label'), ...['step', 'active', 'loose'].map(id => document.getElementById(id).textContent)];
    });
    expect(result).toEqual(['Schnellzugriff: Agents', 'Schnellzugriff: Agents', '9 Schritte, Schritt 2', 'Roleplay ist aktiv', 'Nori']);
});

test('text that is already a translation is not translated again by a ${n} key', async ({ page }) => {
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    await page.setContent(`
        <main id="root">
            <p id="placed" title=" Use o tokenizador AI21 ">  Use o tokenizador AI21  </p>
            <p id="twice">Use AI21 Tokenizer</p>
            <p id="english">Use Claude</p>
        </main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');
    const result = await page.evaluate(() => {
        // Portuguese values that begin with the English word 'Use' beside the 'Use ${0}' key, as in pt-br.json.
        const dictionary = { 'Use ${0}': 'Usar ${0}', 'Use AI21 Tokenizer': 'Use o tokenizador AI21' };
        const root = document.getElementById('root');
        const read = () => ['placed', 'twice', 'english'].map(id => document.getElementById(id)).map(element => [element.textContent, element.title]);
        window.localizeControls(root, dictionary);
        const first = read();
        // A template localised as a string and then again when the page inserts it, as renderTemplateAsync and the observer do.
        window.localizeControls(root, dictionary);
        return { first, second: read() };
    });
    const expected = [['  Use o tokenizador AI21  ', ' Use o tokenizador AI21 '], ['Use o tokenizador AI21', ''], ['Usar Claude', '']];
    expect(result).toEqual({ first: expected, second: expected });
});

test('drawer toggles are labelled with the phrase the app supplies, before and after a toggle', async ({ page }) => {
    const source = await readFile(new URL('../public/scripts/a11y.js', import.meta.url), 'utf8');
    await page.setContent(`
        <div class="inline-drawer" id="drawer">
            <div class="inline-drawer-toggle inline-drawer-header"><b>Einstellungen</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
            <div class="inline-drawer-content">Text</div>
        </div>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.drawerLabels = { initAccessibility, setToggleLabelFormatter };` });
    await page.waitForFunction(() => typeof window.drawerLabels?.setToggleLabelFormatter === 'function');
    const result = await page.evaluate(() => {
        const drawer = document.getElementById('drawer');
        const icon = drawer.querySelector('.inline-drawer-icon');
        const toggled = () => {
            drawer.dispatchEvent(new CustomEvent('inline-drawer-toggle', { bubbles: true }));
            return [icon.getAttribute('aria-label'), icon.getAttribute('aria-expanded')];
        };
        // Without a formatter (the login page, or English) the label is the English phrase.
        window.drawerLabels.initAccessibility();
        const english = [icon.getAttribute('aria-label'), icon.getAttribute('aria-expanded')];
        // script.js passes t`Collapse ${label}` and t`Expand ${label}`; German puts the verb last.
        window.drawerLabels.setToggleLabelFormatter((expanded, label) => expanded ? `${label} einklappen` : `${label} ausklappen`);
        const collapsed = toggled();
        icon.classList.replace('down', 'up');
        return { english, collapsed, expanded: toggled() };
    });
    expect(result).toEqual({
        english: ['Expand Einstellungen', 'false'],
        collapsed: ['Einstellungen ausklappen', 'false'],
        expanded: ['Einstellungen einklappen', 'true'],
    });
});

test('an exact entry wins over a ${0} pattern that would otherwise catch the caption', async ({ page }) => {
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
    const dictionaries = {};
    for (const lang of ['de-de', 'it-it']) dictionaries[lang] = { ...await readJson(`../public/locales/${lang}.json`), ...await readJson(`../public/locales/neconyan/${lang}.json`) };
    // Each caption matches the ${0} pattern beside it; the exact entry is what the page must show.
    const pairs = [
        ['de-de', 'Expand ${0}', 'Expand sidebar'],
        ['de-de', 'Expand ${0}', 'Expand the selection with more detail'],
        ['de-de', 'Collapse ${0}', 'Collapse extra blank lines'],
        ['it-it', 'Expand ${0}', 'Expand sidebar'],
        ['it-it', 'Expand ${0}', 'Expand the selection with more detail'],
        ['it-it', 'Collapse ${0}', 'Collapse extra blank lines'],
        ['de-de', 'Pin ${0}', 'Pin for this scene'],
        ['de-de', 'Pin ${0}', 'Pin message'],
        ['it-it', 'Pin ${0}', 'Pin for this scene'],
        ['it-it', 'Pin ${0}', 'Pin message'],
        ['it-it', 'Unpin ${0}', 'Unpin message'],
        ['de-de', 'Unpin ${0}', 'Unpin message'],
        ['de-de', 'Close ${0}', 'Close Home and return to the current mode'],
        ['de-de', 'Close ${0}', 'Close reasoning'],
        ['de-de', 'Close ${0}', 'Close source'],
        ['it-it', 'Close ${0}', 'Close Home and return to the current mode'],
        ['it-it', 'Close ${0}', 'Close reasoning'],
        ['it-it', 'Close ${0}', 'Close source'],
    ];
    for (const [lang, pattern, caption] of pairs) {
        expect(dictionaries[lang][pattern], `${lang} ${pattern}`).toMatch(/\$\{0\}/);
        expect(dictionaries[lang][caption], `${lang} ${caption}`).toBeTruthy();
        expect(new RegExp(`^${pattern.replace('${0}', '(.+)')}$`).test(caption), `${lang} ${caption} matches ${pattern}`).toBe(true);
    }
    await page.setContent(`<main>${pairs.map(([, , caption], index) => `<p id="caption-${index}" title="${caption}">${caption}</p>`).join('')}</main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');
    const shown = await page.evaluate(([dictionaries, pairs]) => pairs.map(([lang], index) => {
        const element = document.getElementById(`caption-${index}`);
        window.localizeControls(element, dictionaries[lang]);
        return [element.textContent, element.title];
    }), [dictionaries, pairs]);
    expect(shown).toEqual(pairs.map(([lang, , caption]) => [dictionaries[lang][caption], dictionaries[lang][caption]]));
});

test('preset selectors marked as data keep their option names, however the options arrive', async ({ page }) => {
    // This calls localizeControls() the way i18n.js does (whole document at load, then each added option
    // through the MutationObserver). It does not load i18n.js itself; the real observer is covered by a browser check.
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    await page.setContent(`
        <main id="root">
            <div id="home">
                <select id="marked" data-preset-manager-for="context" data-i18n-ignore aria-label="Chat Completion Preset">
                    <option value="Default">Default</option>
                    <option value="Neutral">Neutral</option>
                </select>
            </div>
            <div id="elsewhere"></div>
            <select id="control"><option>Default</option><option>Neutral</option></select>
        </main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');
    const result = await page.evaluate(() => {
        const dictionary = { Default: 'Padrão', Neutral: 'Neutro', 'Chat Completion Preset': 'Predefinição' };
        const marked = document.getElementById('marked');
        const texts = select => [...select.options].map(option => option.text);
        const shown = {};

        // 1. Whole-document pass at load; the unmarked control proves the dictionary is live.
        window.localizeControls(document, dictionary);
        shown.atLoad = texts(marked);
        shown.control = texts(document.getElementById('control'));

        // 2. An option appended later and passed as the root, as the observer does.
        const appended = document.createElement('option');
        appended.value = 'Default';
        appended.textContent = 'Default';
        marked.append(appended);
        window.localizeControls(appended, dictionary);
        shown.appended = appended.text;

        // 3. An option whose text is set after it was appended.
        const late = document.createElement('option');
        marked.append(late);
        late.textContent = 'Neutral';
        window.localizeControls(late, dictionary);
        shown.late = late.text;

        // 4. The marked select moved to another parent and localised again.
        document.getElementById('elsewhere').append(marked);
        window.localizeControls(document.getElementById('elsewhere'), dictionary);
        window.localizeControls(marked, dictionary);
        shown.moved = texts(marked);

        // 5. The select's own aria-label is not touched by this path.
        shown.ariaLabel = marked.getAttribute('aria-label');
        return shown;
    });
    expect(result).toEqual({
        atLoad: ['Default', 'Neutral'],
        control: ['Padrão', 'Neutro'],
        appended: 'Default',
        late: 'Neutral',
        moved: ['Default', 'Neutral', 'Default', 'Neutral'],
        ariaLabel: 'Chat Completion Preset',
    });
});

// Names and other text a person wrote must show as written, while the interface's own captions on the same surfaces keep translating.
// 'Defect' assertions fail on code before the user-text change and pass after it; 'preservation' assertions pass on both.
async function mergedDictionary(lang) {
    const readJson = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
    return { ...await readJson(`../public/locales/${lang}.json`), ...await readJson(`../public/locales/neconyan/${lang}.json`) };
}

async function openLocaliser(page, markup) {
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    await page.setContent(`<main id="root">${markup}</main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');
}

test('the top bar title, panel heading, Quick Reply label and sprite folder show a value that equals a key as written (pt-br)', async ({ page }) => {
    const dictionary = await mergedDictionary('pt-br');
    // The values are keys of the real dictionary, as the names people give things can be.
    for (const key of ['Thoughts', 'Summary', 'Continue', 'Solo']) expect(dictionary[key], key).toBeTruthy();
    await openLocaliser(page, `
        <div id="sb-topbar-title" title="Thoughts">Thoughts</div>
        <div id="rm_button_selected_ch"><h2>Summary</h2></div>
        <div><span class="qr--button-label">Continue</span></div>
        <div><span id="sprite-label">Sprite set:</span> <span id="image_list_header_name">Solo</span></div>
        <p id="control">Thoughts</p>`);
    const result = await page.evaluate(dictionary => {
        window.localizeControls(document.getElementById('root'), dictionary);
        const text = selector => document.querySelector(selector).textContent;
        return {
            topbar: [text('#sb-topbar-title'), document.getElementById('sb-topbar-title').title],
            heading: text('#rm_button_selected_ch h2'),
            qrLabel: text('.qr--button-label'),
            spriteName: text('#image_list_header_name'),
            spriteLabel: text('#sprite-label'),
            control: text('#control'),
        };
    }, dictionary);
    // Defect assertions: the four value elements.
    expect.soft({ topbar: result.topbar, heading: result.heading, qrLabel: result.qrLabel, spriteName: result.spriteName }, 'defect: values as written').toEqual({
        topbar: ['Thoughts', 'Thoughts'], heading: 'Summary', qrLabel: 'Continue', spriteName: 'Solo',
    });
    // Preservation assertions: the built-in caption beside a value, and an ordinary element, still translate.
    expect({ spriteLabel: result.spriteLabel, control: result.control }, 'preservation: captions still translate').toEqual({
        spriteLabel: 'Conjunto de sprites:', control: 'Pensamentos',
    });
});

test('a translate="no" slot keeps a value, and translates the fallback after the attribute is removed, each time it is rewritten (pt-br)', async ({ page }) => {
    const dictionary = await mergedDictionary('pt-br');
    await openLocaliser(page, '<span id="slot" class="sb-conversation-pal-kind"></span><button id="recent" title="Summary" aria-label="Summary" translate="no"><span>Summary</span><small>Chat</small></button>');
    const result = await page.evaluate(dictionary => {
        const slot = document.getElementById('slot');
        // As the render code does: a value sets the attribute, the built-in fallback removes it.
        const write = (text, isValue) => {
            slot.textContent = text;
            if (isValue) slot.setAttribute('translate', 'no');
            else slot.removeAttribute('translate');
            window.localizeControls(document.getElementById('root'), dictionary);
            return slot.textContent;
        };
        const shown = [write('Solo', true), write('Solo', false), write('Solo', true), write('Solo', false)];
        const recent = document.getElementById('recent');
        window.localizeControls(document.getElementById('root'), dictionary);
        return { shown, recent: [recent.title, recent.getAttribute('aria-label'), recent.querySelector('span').textContent, recent.querySelector('small').textContent] };
    }, dictionary);
    // Preservation assertions (the localiser already honours translate="no"; the render code is what must write it, see user-text-render.e2e.js).
    expect(result.shown).toEqual(['Solo', 'Individual', 'Solo', 'Individual']);
    expect(result.recent).toEqual(['Summary', 'Summary', 'Summary', 'Chat']);
});

test('a protected element keeps the captions the code translated, and English ones inside it stay English, so the code must translate them (pt-br)', async ({ page }) => {
    const dictionary = await mergedDictionary('pt-br');
    await openLocaliser(page, `
        <span id="stack" translate="no" title="Alice, Bob">
            <span id="translated" title="Personagem" aria-label="Mostrar imagem completa de Alice"></span>
            <span id="english" title="Character" aria-label="Show full picture for Bob"></span>
        </span>
        <select id="sets"><option translate="no">Default</option><option id="placeholder">-- Select QR Set --</option></select>`);
    const result = await page.evaluate(dictionary => {
        window.localizeControls(document.getElementById('root'), dictionary);
        const late = document.createElement('option');
        late.setAttribute('translate', 'no');
        late.textContent = 'Summary';
        document.getElementById('sets').append(late);
        // As the observer in i18n.js passes each added node.
        window.localizeControls(late, dictionary);
        const read = id => [document.getElementById(id).title, document.getElementById(id).getAttribute('aria-label')];
        return { translated: read('translated'), english: read('english'), options: [...document.getElementById('sets').options].map(option => option.text) };
    }, dictionary);
    // Preservation assertions.
    expect(result.translated).toEqual(['Personagem', 'Mostrar imagem completa de Alice']);
    expect(result.english).toEqual(['Character', 'Show full picture for Bob']);
    expect(result.options).toEqual(['Default', '-- Selecione um conjunto de QR --', 'Summary']);
});

async function openWithLocalizeString(page, markup) {
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    await page.setContent(`<main id="root">${markup}</main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls; window.localizeString = localizeString;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function' && typeof window.localizeString === 'function');
}

test('the lookup option for whole messages changed nothing on screen: a hole that is a key is still translated by the localiser, and kept by localizeString', async ({ page }) => {
    await openWithLocalizeString(page, '<p id="open">Open Home</p>');
    const result = await page.evaluate(() => {
        const dictionary = { 'Open ${0}': 'Abrir ${0}', Home: 'Início' };
        const message = window.localizeString('Open Home', dictionary);
        window.localizeControls(document.getElementById('root'), dictionary);
        return { onScreen: document.getElementById('open').textContent, message };
    });
    expect(result).toEqual({ onScreen: 'Abrir Início', message: 'Abrir Home' });
});

// Characterisation: this passes on the code before the change too (the localiser already finds the six sentences through
// their own keys when the keys exist). It pins what the extension updater toasts rely on.
test('the six extension updater refusals are translated whole by the localiser, folder name as written', async ({ page }) => {
    const verbs = ['installed', 'updated', 'managed', 'switched', 'moved', 'deleted'];
    await openWithLocalizeString(page, verbs.map(verb => `<p id="${verb}">ChatCompletionTabs comes with Neconyan, so it cannot be ${verb} from the extension updater.</p>`).join(''));
    const result = await page.evaluate(verbs => {
        const values = { installed: 'instalada', updated: 'atualizada', managed: 'gerenciada', switched: 'trocada', moved: 'movida', deleted: 'excluída' };
        const dictionary = {};
        for (const verb of [...verbs].reverse()) {
            dictionary[`\${0} comes with Neconyan, so it cannot be ${verb} from the extension updater.`] = `\${0} vem com o Neconyan e não pode ser ${values[verb]} pelo atualizador.`;
        }
        window.localizeControls(document.getElementById('root'), dictionary);
        return verbs.map(verb => document.getElementById(verb).textContent);
    }, verbs);
    expect(result).toEqual([
        'ChatCompletionTabs vem com o Neconyan e não pode ser instalada pelo atualizador.',
        'ChatCompletionTabs vem com o Neconyan e não pode ser atualizada pelo atualizador.',
        'ChatCompletionTabs vem com o Neconyan e não pode ser gerenciada pelo atualizador.',
        'ChatCompletionTabs vem com o Neconyan e não pode ser trocada pelo atualizador.',
        'ChatCompletionTabs vem com o Neconyan e não pode ser movida pelo atualizador.',
        'ChatCompletionTabs vem com o Neconyan e não pode ser excluída pelo atualizador.',
    ]);
});

// M71: one proof per userText entry the change adds (rule F). Each element only ever shows a name a person chose. The name equals a pt-br
// key, so it must stay as written, while an unmarked control beside it, of the same tag, still translates. Each fails on the code before the
// change, where the entry is missing.
for (const [selector, attribute, where] of [
    ['#an_chara_name', 'id="an_chara_name"', 'Author\'s Note character name (authors-note.js)'],
    ['#extension_floating_chara_editing', 'id="extension_floating_chara_editing"', 'Author\'s Note note being edited (authors-note.js renderNoteSlot)'],
    ['.an-note-name', 'class="an-note-name"', 'Author\'s Note character note list (authors-note.js renderCharaNoteList)'],
    ['.group_select_block_list', 'class="group_select_block_list"', 'group card member names (group-chats.js)'],
    ['.select_chat_block_filename', 'class="select_chat_block_filename"', 'Manage chats file names (index.html template)'],
    ['.sb-chat-file-title', 'class="sb-chat-file-title"', 'chat file rows (neconyan-tabs.js createChatFileButton)'],
    ['.scratchpad-source', 'class="scratchpad-source"', 'Scratchpad source chat (scratchpad/index.js)'],
    ['.sbca-filename', 'class="sbca-filename"', 'Chats archive file names'],
    ['.sbca-owner', 'class="sbca-owner"', 'Chats archive owner names'],
    ['.sbca-owner-choice-name', 'class="sbca-owner-choice-name"', 'Chats archive owner choices'],
    ['.neconyan-lorebook-book-name', 'class="neconyan-lorebook-book-name"', 'lorebook library card names (neconyan-native-workspaces.js)'],
]) {
    test(`userText ${selector}: a name that equals a key stays as written, and an unmarked control beside it translates (pt-br)`, async ({ page }) => {
        const dictionary = await mergedDictionary('pt-br');
        for (const key of ['Default', 'Summary']) expect(dictionary[key], key).toBeTruthy();
        await openLocaliser(page, `<div><span ${attribute} title="Summary">Default</span><span id="control" title="Summary">Default</span></div>`);
        const result = await page.evaluate(([query, dictionary]) => {
            window.localizeControls(document.getElementById('root'), dictionary);
            const marked = document.querySelector(query);
            const control = document.getElementById('control');
            return { marked: [marked.textContent, marked.title], control: [control.textContent, control.title] };
        }, [selector, dictionary]);
        expect.soft(result.marked, `defect: ${where} keeps the name as written`).toEqual(['Default', 'Summary']);
        expect(result.control, 'preservation: an unmarked control translates').toEqual([dictionary.Default, dictionary.Summary]);
    });
}

test('textarea attributes are localised unless marked ignored or inside protected user text', async ({ page }) => {
    await openLocaliser(page, `
        <textarea id="plain" placeholder="Recent" title="Home" aria-label="Connections">Recent</textarea>
        <textarea id="direct" placeholder="Recent" title="Home" aria-label="Connections">Recent</textarea>
        <textarea id="ignore-attr" data-i18n-ignore placeholder="Recent" title="Home" aria-label="Connections">Recent</textarea>
        <textarea id="translate-no" translate="no" placeholder="Recent" title="Home" aria-label="Connections">Recent</textarea>
        <textarea id="notranslate" class="notranslate" placeholder="Recent" title="Home" aria-label="Connections">Recent</textarea>
        <div data-i18n-ignore>
            <textarea id="ancestor-ignore" placeholder="Recent" title="Home" aria-label="Connections">Recent</textarea>
        </div>
        <pre id="pre" title="Home">Recent</pre>`);
    const result = await page.evaluate(() => {
        const dictionary = { Recent: 'Neu', Home: 'Start', Connections: 'Verbindungen' };
        const readAttrs = id => {
            const el = document.getElementById(id);
            return {
                placeholder: el.getAttribute('placeholder'),
                title: el.getAttribute('title'),
                ariaLabel: el.getAttribute('aria-label'),
                text: el.textContent,
            };
        };

        // Direct-root pass on both an unmarked textarea and protected textareas before walking #root.
        window.localizeControls(document.getElementById('direct'), dictionary);
        for (const id of ['ignore-attr', 'translate-no', 'notranslate', 'ancestor-ignore', 'pre']) {
            window.localizeControls(document.getElementById(id), dictionary);
        }
        const directOnly = {
            direct: readAttrs('direct'),
            ignoreAttr: readAttrs('ignore-attr'),
            translateNo: readAttrs('translate-no'),
            notranslate: readAttrs('notranslate'),
            ancestorIgnore: readAttrs('ancestor-ignore'),
            pre: readAttrs('pre'),
        };

        // TreeWalker pass from #root.
        window.localizeControls(document.getElementById('root'), dictionary);
        return {
            directOnly,
            walked: {
                plain: readAttrs('plain'),
                ignoreAttr: readAttrs('ignore-attr'),
                translateNo: readAttrs('translate-no'),
                notranslate: readAttrs('notranslate'),
                ancestorIgnore: readAttrs('ancestor-ignore'),
                pre: readAttrs('pre'),
            },
        };
    });

    const translated = { placeholder: 'Neu', title: 'Start', ariaLabel: 'Verbindungen', text: 'Recent' };
    const untouched = { placeholder: 'Recent', title: 'Home', ariaLabel: 'Connections', text: 'Recent' };
    const untouchedPre = { placeholder: null, title: 'Home', ariaLabel: null, text: 'Recent' };
    expect(result).toEqual({
        directOnly: {
            direct: translated,
            ignoreAttr: untouched,
            translateNo: untouched,
            notranslate: untouched,
            ancestorIgnore: untouched,
            pre: untouchedPre,
        },
        walked: {
            plain: translated,
            ignoreAttr: untouched,
            translateNo: untouched,
            notranslate: untouched,
            ancestorIgnore: untouched,
            pre: untouchedPre,
        },
    });
});

function sliceDeclaration(text, name) {
    const match = text.match(new RegExp(`^(?:export )?(?:async )?(?:function|class) ${name}\\b[^]*?\\n}$`, 'm'));
    if (match) return match[0].replace(/^export /, '');
    const constant = text.match(new RegExp(`^const ${name}\\b[^\\n]*;`, 'm'));
    return constant ? constant[0] : null;
}

async function assembledLocale(lang) {
    const readJson = async file => JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
    return assembleLocaleData({
        base: await readJson(`../public/locales/${lang}.json`),
        supplement: await readJson(`../public/locales/neconyan/${lang}.json`),
        catalogue: await readJson('../public/locales/neconyan/en.json'),
    });
}

async function openSlicedRenderer(page, fileMap, lang) {
    const sources = {};
    for (const [relativePath, names] of Object.entries(fileMap)) {
        const text = await readFile(new URL(relativePath, import.meta.url), 'utf8');
        for (const name of names) {
            const decl = sliceDeclaration(text, name);
            expect(decl, `declaration ${name} in ${relativePath}`).toBeTruthy();
            sources[name] = decl;
        }
    }
    const readJson = async filePath => JSON.parse(await readFile(new URL(filePath, import.meta.url), 'utf8'));
    const [base, supplement, aliases] = await Promise.all([
        readJson(`../public/locales/${lang}.json`),
        readJson(`../public/locales/neconyan/${lang}.json`),
        readJson('../public/locales/neconyan/en-aliases.json'),
    ]);
    await page.setContent('<main id="root"></main>');
    const assemblySource = await readFile(new URL('../public/scripts/locale-assembly.js', import.meta.url), 'utf8');
    await page.addScriptTag({
        type: 'module',
        content: `${assemblySource}\nwindow.assembleLocaleData = assembleLocaleData;\nwindow.tableForKey = tableForKey;`,
    });
    await page.addScriptTag({ type: 'module', content: `${await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8')}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function' && typeof window.assembleLocaleData === 'function');
    await page.addScriptTag({ content: await readFile(new URL('../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8') });
    const assembled = await page.evaluate(([slicedSources, localeInputs]) => {
        const { dictionary: dict, scoped } = window.assembleLocaleData(localeInputs);
        const target = {};
        const noop = () => undefined;
        const scope = new Proxy(target, {
            has: (object, key) => typeof key === 'string' && (key in object || !(key in globalThis)),
            get: (object, key) => {
                if (typeof key !== 'string' || key in object) return object[key];
                return noop;
            },
        });
        for (const [name, code] of Object.entries(slicedSources)) {
            if (code.startsWith('const ')) {
                scope[name] = new Function('scope', `with (scope) { ${code}\nreturn ${name}; }`)(scope);
            } else {
                scope[name] = new Function('scope', `with (scope) { return (${code}); }`)(scope);
            }
        }
        const translate = (text, key = null) => {
            const lookupKey = key || text;
            const table = window.tableForKey(lookupKey, dict, scoped);
            return table?.[lookupKey] || text;
        };
        const t = (strings, ...values) => translate(
            strings.reduce((result, part, i) => result + part + (values[i] !== undefined ? `\${${i}}` : ''), ''),
        ).replace(/\$\{(\d+)\}/g, (_match, index) => values[index]);
        const translateElement = element => {
            const keys = element.getAttribute('data-i18n')?.split(';') ?? [];
            for (const key of keys) {
                const attributeMatch = key.match(/^\[([^\]]+)\](.+)$/s);
                if (attributeMatch) {
                    const localizedValue = window.tableForKey(attributeMatch[2], dict, scoped)?.[attributeMatch[2]];
                    if (localizedValue || localizedValue === '') element.setAttribute(attributeMatch[1], localizedValue);
                } else {
                    const localizedValue = window.tableForKey(key, dict, scoped)?.[key];
                    if (localizedValue || localizedValue === '') element.textContent = localizedValue;
                }
            }
        };
        const applyLocale = (root = document) => {
            if (root instanceof Element && root.hasAttribute('data-i18n')) translateElement(root);
            root.querySelectorAll('[data-i18n]').forEach(translateElement);
            window.localizeControls(root, dict);
        };
        scope.translate = translate;
        scope.t = t;
        window.renderHarness = { scope, dictionary: dict, scoped, t, translate, translateElement, applyLocale };
        return dict;
    }, [sources, { base, supplement, catalogue: aliases }]);
    return assembled;
}

test('Caption displays preserve every audit macro and escaped lorebook failure detail', async ({ page }) => {
    await openSlicedRenderer(page, {
        '../public/scripts/extensions/third-party/MacroEnhanced/src/auditor/auditor-ui.js': ['fixFor', 'renderFindingCard'],
        '../public/scripts/extensions/third-party/MacroEnhanced/src/dom.js': ['el'],
        '../public/scripts/localization-format.js': ['formatLocaleSlots'],
        '../public/scripts/lorebook-link-cleanup.js': ['rewriteLorebookLinks', 'reportFailures'],
        '../public/scripts/lorebook-link-rewrite.js': ['runLorebookLinkSteps'],
        '../public/scripts/utils.js': ['escapeHtml'],
    }, 'tr-tr');
    const results = await page.evaluate(async () => {
        const { scope, scoped, dictionary, translate } = window.renderHarness;
        Object.assign(scoped, {
            'scoped.lorebook_cleanup.personas': 'PersonaFixture',
            'scoped.macro_audit.fix_time': 'T ${0}', 'scoped.macro_audit.fix_date': 'D ${1} ${0}',
            'scoped.macro_audit.fix_random': 'P ${1} ${0}', 'scoped.macro_audit.fix_roll': 'R ${0}',
            'scoped.macro_audit.fix_other': 'O ${2} ${0} ${1}',
        });
        const root = document.getElementById('root');
        const fail = async () => { throw Error('<b>$&'); };
        globalThis.SillyTavern = { getContext: () => ({ translate }) };
        Object.assign(scope, {
            renderMacroText: text => scope.el('code', '', text), VERDICT_TEXT: {},
            planCardLinkRewrites: () => [{ owner: 'personas' }], rewritePersonaLinks: fail, rewriteCard: fail,
            closedChatSteps: () => [], closedStorySteps: () => [], notebookResults: () => ({ moved: 0, failed: [] }),
            i18n: { localizeMessage: text => text },
            toastr: { error: html => root.insertAdjacentHTML('beforeend', html) },
        });
        await scope.rewriteLorebookLinks('My book');
        for (const name of ['time', 'date', 'random', 'roll', 'other']) {
            root.append(scope.renderFindingCard({ name, verdict: 'costly', count: 1, sourceLabel: 'My card' }));
        }
        for (let pass = 0; pass < 2; pass++) window.localizeControls(root, dictionary);
        return { lines: [...root.querySelectorAll('li')].map(n => n.textContent), elements: root.querySelectorAll('li b').length,
            fixes: [...root.querySelectorAll('.me-audit-fix')].map(n => n.textContent) };
    });
    expect(results.lines).toEqual(['PersonaFixture: <b>$&', 'personas: <b>$&']);
    expect(results.elements).toBe(0);
    expect(results.fixes).toEqual(['T {{timeofday}}', 'D {{daily}} {{season}}', 'P {{rollonce}} {{listpick}}', 'R {{rollonce}}', 'O {{daily}} {{freeze}} {{sticky}}']);
});

test('Meower real renderers protect user and model content while keeping UI fallbacks and composer frames translatable (tr-tr)', async ({ page }) => {
    const trDict = await openSlicedRenderer(page, {
        '../public/scripts/localization-format.js': ['formatLocaleSlots'],
        '../public/scripts/extensions/third-party/Neconyan-Hopper/src/api.js': ['listPersonas', 'getPersona', 'getScenarioNotes'],
        '../public/scripts/extensions/third-party/Neconyan-Hopper/src/core.js': ['deriveAccounts', 'accountKey', 'handleFromName', 'stringValue'],
        '../public/scripts/extensions/third-party/Neconyan-Hopper/src/ui.js': [
            'el', 'icon', 'hostTag', 'sessionDisplayName', 'button', 'field', 'checkbox', 'settingsGroup',
            'bodyNode', 'pollVotersNode', 'pollNode', 'imageNode', 'engagementNode',
            'replyNode', 'repostedReplyNode', 'postNode', 'quoteNode',
            'replyComposer', 'attachMentionPicker', 'timelineView',
            'profileView', 'notificationsView', 'whoToFollow', 'settingsView', 'sessionBar',
        ],
    }, 'tr-tr');
    for (const key of [
        'Nice to meet you!', 'Summary', 'Image post', 'Post', 'you', 'Reply',
        'Reply to @${0}', 'Reply as ${0}...', 'Reply as ${0}',
        'Voted by ${0}', 'Open image: ${0}', 'Open image', 'Write a round of posts about ${0}',
        'Unnamed group', 'Use the current connection', 'Unassigned', 'Default', 'You',
    ]) {
        expect(trDict[key], key).toBeTruthy();
    }

    const result = await page.evaluate(() => {
        const { scope, dictionary, t } = window.renderHarness;
        globalThis.SillyTavern = {
            getContext: () => ({
                t,
                characters: [],
                groups: [{ id: 'g1', name: 'Default', members: ['c1'] }, { id: 'g2', name: '', members: ['c1'] }],
                powerUserSettings: { personas: { pe1: 'Default', pe2: 'You', pe3: '' } },
            }),
        };

        const persona = { key: 'persona:me', kind: 'persona', name: 'Summary', handle: 'default', bio: 'Nice to meet you!', location: 'Nice to meet you!' };
        const charAcc = { key: 'char:c1', kind: 'character', name: 'Summary', handle: 'default', bio: 'Nice to meet you!', location: 'Nice to meet you!' };
        const accountsByKey = new Map([[persona.key, persona], [charAcc.key, charAcc]]);

        const mainPost = {
            id: 'p1',
            authorKey: charAcc.key,
            authorSnapshot: charAcc,
            body: 'Nice to meet you!',
            createdAt: 1000,
            poll: { question: 'Nice to meet you!', options: [{ text: 'Nice to meet you!' }] },
        };
        const imgPost = { id: 'p2', authorKey: charAcc.key, body: '', image: { url: '/img/x.png' }, createdAt: 1001 };
        const emptyPost = { id: 'p3', authorKey: charAcc.key, body: '', createdAt: 1002 };
        const replyItem = { id: 'r1', postId: 'p1', type: 'reply', actorKey: charAcc.key, actorSnapshot: charAcc, content: 'Nice to meet you!', createdAt: 1003 };
        const repostReplyItem = { id: 'rr1', postId: 'p1', type: 'repost', parentInteractionId: 'r1', actorKey: charAcc.key, actorSnapshot: charAcc, content: 'Nice to meet you!', createdAt: 1004 };
        const quoteRepostItem = { id: 'q1', postId: 'p1', type: 'repost', actorKey: charAcc.key, actorSnapshot: charAcc, content: 'Nice to meet you!', createdAt: 1005 };

        let currentPersona = persona;
        const postsById = new Map([[mainPost.id, mainPost], [imgPost.id, imgPost], [emptyPost.id, emptyPost]]);
        const interactionsById = new Map([[replyItem.id, replyItem], [repostReplyItem.id, repostReplyItem], [quoteRepostItem.id, quoteRepostItem]]);
        const notifGroups = {
            likes: [
                { id: 'n1', kind: 'like', postId: 'p1', actorKey: charAcc.key, actorSnapshot: charAcc, content: 'Nice to meet you!', createdAt: 2000 },
                { id: 'n2', kind: 'like', postId: 'p2', actorKey: charAcc.key, actorSnapshot: charAcc, content: '', createdAt: 2001 },
                { id: 'n3', kind: 'like', postId: 'p3', actorKey: charAcc.key, actorSnapshot: charAcc, content: '', createdAt: 2002 },
            ],
            replies: [],
            posts: [],
        };

        Object.assign(scope, {
            KIND_CHARACTER: 'character',
            KIND_PERSONA: 'persona', unnamedPersonas: new WeakSet(),
            REPLY_MAX_CHARS: 500,
            FEED_LIMIT: 160,
            REPLY_LIMIT: 12,
            NOTIFICATION_LIMIT: 50,
            SEARCH_DEBOUNCE_MS: 150,
            NOTIFICATION_TABS: [['likes', 'Likes'], ['replies', 'Replies'], ['posts', 'Posts']],
            NOTIFICATION_VERB: { like: 'liked your post', reply: 'replied to you', post: 'posted' },
            NOTIFICATION_EMPTY: { likes: 'No likes', replies: 'No replies', posts: 'No posts' },
            dateFormat: { format: () => 'now' },
            accountsByHandle: new Map(),
            postsById,
            interactionsById,
            replyDrafts: new Map(),
            listLimits: new Map(),
            mentionPickerId: 0,
            searchOpen: false,
            mutationTask: null,
            pendingReplyFocus: null,
            openSettingsGroups: new Set(['Generation']),
            sessionEpoch: 0,
            personaProfileRevision: 0,
            listFilter: '',
            inviteQuery: '',
            promptSectionOpen: false,
            isLive: () => true,
            render: () => {},
            report: () => {},
            refreshAccounts: async () => null,
            openImage: () => {},
            avatarNode: () => scope.el('span'),
            numberInput: value => scope.el('input', { attrs: { type: 'number', value: String(value) } }),
            foldSearchText: value => String(value ?? '').toLowerCase(),
            ctx: () => globalThis.SillyTavern.getContext(),
            api: {
                getSession: () => scope.state.session,
                updateSession: (_id, patch) => ({ ...scope.state.session, ...patch }),
                getSettings: () => ({
                    profileId: 'p1',
                    reasoningEffort: '',
                    maxTokens: 4000,
                    active: { mode: 'range', min: 1, max: 3 },
                    quotas: { posts: 4, replies: 4, reposts: 2, likes: 8 },
                    polls: true,
                    incremental: false,
                    concurrency: 2,
                    images: { enabled: false, perRefresh: 0, instructions: '' },
                    tone: '',
                    history: { hours: 24, posts: 12, replies: 4 },
                }),
                listConnectionProfiles: () => [{ id: 'p1', name: 'Default' }],
                listPersonas: () => scope.listPersonas(),
                listSessions: () => [{ id: 's1', name: 'Default', personaId: 'missing' }, { id: 's2', name: 'Default', personaId: 'pe3' }],
                getScenarioNotes: () => [],
                reasoningConnection: () => ({ chat: false }),
                reasoningChoiceSupported: () => true,
            },
            formatCount: n => String(n),
            plural: (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`,
            followingKeys: () => new Set(),
            isNewToMe: () => false,
            isReplyTarget: () => false,
            replyTargetKey: target => JSON.stringify([target.postId, target.parentInteractionId ?? null]),
            answerableOn: () => null,
            interactionsFor: () => [],
            myInteraction: () => null,
            replyStatsFor: () => ({ like: 0, repost: 0, reply: 0, mine: new Map(), items: [] }),
            accountFor: key => accountsByKey.get(key) ?? null,
            nameFor: (key, snap) => accountsByKey.get(key)?.name ?? snap?.name ?? 'Summary',
            handleFor: (key, snap) => accountsByKey.get(key)?.handle ?? snap?.handle ?? 'default',
            personaAccount: () => currentPersona,
            visibleTimelineEntries: () => ({ entries: [], total: 0 }),
            notificationTarget: item => ({ postId: item.postId, interactionId: item.interactionId ?? null }),
            notificationGroups: () => notifGroups,
            mentionQueryAt: value => (value.startsWith('@') ? { start: 0, query: value.slice(1) } : null),
            matchMentionAccounts: accounts => accounts,
            state: {
                tab: 'trending',
                notifTab: 'likes',
                notifSeenBefore: 0,
                timelineSeenBefore: 0,
                engagementFor: 'eng:like',
                profileKey: charAcc.key,
                replyingTo: null,
                busy: false,
                draftReady: true,
                timelineSearch: '',
                characterSearch: '',
                accounts: [persona, charAcc],
                session: {
                    id: 's1',
                    name: 'Default',
                    type: '',
                    personaId: 'pe1',
                    invited: [],
                    scenarioNoteIds: [],
                    strangers: [],
                    ambient: false,
                    personaProfile: { name: '', handle: '', bio: '', location: '' },
                    trends: [{ topic: 'Default', posts: 3 }],
                    follows: {},
                    timelineSeenAt: 0,
                    notificationsSeenAt: 0,
                },
                feed: { posts: [], interactions: [] },
            },
        });

        const root = document.getElementById('root');
        const mount = (id, node) => {
            const box = document.createElement('section');
            box.id = id;
            if (node) box.append(node);
            root.append(box);
            return box;
        };

        mount('post', scope.postNode(mainPost));
        mount('reply', scope.replyNode(replyItem));
        mount('reposted-reply', scope.repostedReplyNode({ post: mainPost, reply: replyItem, repost: repostReplyItem }));
        mount('quote', scope.quoteNode(mainPost, quoteRepostItem));
        mount('engagement', scope.engagementNode('eng', [{ type: 'like', actorKey: charAcc.key, actorSnapshot: charAcc, createdAt: 1000 }]));
        mount('timeline', scope.timelineView());
        mount('profile', scope.profileView());
        mount('notifications', scope.notificationsView());
        mount('who', scope.whoToFollow());
        mount('poll-voters', scope.pollVotersNode([{ actorKey: 'char:v1', actorSnapshot: { name: 'Default', handle: 'you' } }]));
        mount('image-post', scope.imageNode({ id: 'img1', image: { url: '/img/x.png', prompt: 'Default' } }));
        mount('session-bar', scope.sessionBar());
        mount('settings', scope.settingsView());

        const mentionBox = mount('mentions', null);
        const mentionField = document.createElement('textarea');
        mentionBox.append(mentionField);
        scope.attachMentionPicker(mentionField);
        mentionField.value = '@def';
        mentionField.dispatchEvent(new Event('input'));

        mount('composer-named', scope.replyComposer(mainPost));
        const deriveSpeaker = (chosen, profile = '', activeName = '', avatar = 'me') => {
            const host = scope.ctx;
            scope.ctx = () => ({ userAvatar: avatar, name1: activeName, powerUserSettings: { personas: { me: chosen } } });
            const resolved = scope.getPersona('me');
            scope.ctx = host;
            return scope.deriveAccounts({ persona: resolved, profiles: { 'persona:me': { name: profile } } })[0];
        };
        currentPersona = deriveSpeaker('', ' ', 'Someone else', 'different-avatar');
        const rawFallback = JSON.stringify(currentPersona);
        delete window.renderHarness.scoped['scoped.hopper.reply_self_placeholder'];
        const noScope = scope.replyComposer(mainPost).querySelector('textarea').placeholder;
        Object.assign(window.renderHarness.scoped, {
            'scoped.hopper.reply_self_placeholder': 'SelfPlaceholder',
            'scoped.hopper.reply_self': 'SelfLabel',
            'scoped.hopper.reply_to_self': 'SelfFixture ${0}',
        });
        mount('composer-anon', scope.replyComposer(mainPost));
        const chosenLabels = [];
        for (const args of [['You'], ['you'], ['', 'You'], ['', '', 'you']]) {
            currentPersona = deriveSpeaker(...args);
            const field = scope.replyComposer(mainPost).querySelector('textarea');
            chosenLabels.push([currentPersona.name, field.placeholder, field.getAttribute('aria-label')]);
        }
        const sameRaw = JSON.stringify(deriveSpeaker('You')) === rawFallback;
        currentPersona = deriveSpeaker('');
        scope.state.replyingTo = { postId: mainPost.id, parentInteractionId: 'r1' };
        scope.answerableOn = () => replyItem;
        const draftKey = scope.replyTargetKey(scope.state.replyingTo);
        scope.replyDrafts.set(draftKey, 'Summary <b>$&');
        const nested = scope.replyComposer(mainPost).querySelector('textarea');
        currentPersona = deriveSpeaker('', ' you <b>$& ');
        const nestedNamed = scope.replyComposer(mainPost).querySelector('textarea');
        scope.state.replyingTo = null;
        scope.answerableOn = () => null;

        window.localizeControls(root, dictionary);

        currentPersona = persona;
        const youReplyBox = document.createElement('section');
        youReplyBox.id = 'reply-you';
        youReplyBox.append(scope.replyNode({
            id: 'r-you',
            postId: 'p1',
            type: 'reply',
            actorKey: 'char:you',
            actorSnapshot: { kind: 'character', name: 'Summary', handle: 'you' },
            content: 'Nice to meet you!',
            createdAt: 1006,
        }));
        document.body.append(youReplyBox);
        window.localizeControls(youReplyBox, dictionary);
        const youReplyButton = youReplyBox.querySelector('[data-focus-key="reply:r-you"]');

        const texts = selector => [...root.querySelectorAll(selector)].map(node => node.textContent.trim());
        const namedComposer = root.querySelector('#composer-named textarea');
        const anonComposer = root.querySelector('#composer-anon textarea');
        return {
            bodies: {
                post: root.querySelector('#post .sbtw-body').textContent.trim(),
                reply: root.querySelector('#reply .sbtw-body').textContent.trim(),
                repostedReply: root.querySelector('#reposted-reply .sbtw-post-main > .sbtw-body').textContent.trim(),
                quote: root.querySelector('#quote .sbtw-post-main > .sbtw-body').textContent.trim(),
            },
            pollQuestion: root.querySelector('#post .sbtw-poll-question').textContent.trim(),
            pollText: root.querySelector('#post .sbtw-poll-text').textContent.trim(),
            trendTopic: root.querySelector('#timeline .sbtw-trend-topic').textContent.trim(),
            trendButton: {
                title: root.querySelector('#timeline .sbtw-trend').getAttribute('title'),
                ignored: root.querySelector('#timeline .sbtw-trend').hasAttribute('data-i18n-ignore'),
            },
            pollVoters: {
                ariaLabel: root.querySelector('#poll-voters .sbtw-poll-voters').getAttribute('aria-label'),
                title: root.querySelector('#poll-voters .sbtw-poll-voters').getAttribute('title'),
                ignored: root.querySelector('#poll-voters .sbtw-poll-voters').hasAttribute('data-i18n-ignore'),
            },
            imageButton: {
                ariaLabel: root.querySelector('#image-post .sbtw-image').getAttribute('aria-label'),
                title: root.querySelector('#image-post .sbtw-image').getAttribute('title'),
                ignored: root.querySelector('#image-post .sbtw-image').hasAttribute('data-i18n-ignore'),
            },
            sessionOptions: [...root.querySelectorAll('#session-bar select option')].map(option => ({
                text: option.textContent.trim(),
                ignored: option.hasAttribute('data-i18n-ignore'),
            })),
            settingsSelects: [...root.querySelectorAll('#settings select')].map(select => [...select.options].map(option => ({
                value: option.value,
                text: option.textContent.trim(),
                ignored: option.hasAttribute('data-i18n-ignore'),
            }))),
            bio: root.querySelector('#profile .sbtw-bio').textContent.trim(),
            location: root.querySelector('#profile .sbtw-location span').textContent.trim(),
            names: texts('.sbtw-name'),
            handles: texts('.sbtw-handle'),
            notificationPreviews: texts('#notifications .sbtw-notification-preview'),
            namedComposer: [namedComposer.getAttribute('placeholder'), namedComposer.getAttribute('aria-label')],
            anonComposer: [anonComposer.getAttribute('placeholder'), anonComposer.getAttribute('aria-label')],
            noScope, sameRaw, chosenLabels, nested: [nested.placeholder, nested.getAttribute('aria-label'), nested.value],
            nestedNamed: [nestedNamed.getAttribute('aria-label'), nestedNamed.value],
            youReplyButton: {
                ariaLabel: youReplyButton.getAttribute('aria-label'),
                title: youReplyButton.getAttribute('title'),
                text: youReplyButton.textContent.trim(),
                ignored: youReplyButton.hasAttribute('data-i18n-ignore'),
            },
        };
    });

    expect(result.bodies).toEqual({
        post: 'Nice to meet you!',
        reply: 'Nice to meet you!',
        repostedReply: 'Nice to meet you!',
        quote: 'Nice to meet you!',
    });
    expect(result.pollQuestion).toBe('Nice to meet you!');
    expect(result.pollText).toBe('Nice to meet you!');
    expect(result.trendTopic).toBe('Default');
    expect(result.trendButton).toEqual({
        title: 'Default hakkında bir tur gönderi yazın',
        ignored: true,
    });
    expect(result.pollVoters).toEqual({
        ariaLabel: 'Oylayan: Default (@you)',
        title: 'Oylayan: Default (@you)',
        ignored: true,
    });
    expect(result.imageButton).toEqual({
        ariaLabel: 'Görseli aç: Default',
        title: 'Görseli aç',
        ignored: true,
    });
    expect(result.sessionOptions).toEqual([
        { text: 'Default · Atanmamış', ignored: true },
        { text: `Default · ${trDict.You}`, ignored: true },
    ]);
    expect(result.settingsSelects[0]).toEqual([
        { value: 'pe1', text: 'Default', ignored: true },
        { value: 'pe2', text: 'You', ignored: true },
        { value: 'pe3', text: trDict.You, ignored: false },
    ]);
    expect(result.settingsSelects[1]).toEqual([
        { value: '', text: 'Bir grup seçin...', ignored: false },
        { value: 'g1', text: 'Default', ignored: true },
        { value: 'g2', text: 'Adsız grup', ignored: false },
    ]);
    expect(result.settingsSelects[2]).toEqual([
        { value: '', text: 'Geçerli bağlantıyı kullanın', ignored: false },
        { value: 'p1', text: 'Default', ignored: true },
    ]);
    expect(result.bio).toBe('Nice to meet you!');
    expect(result.location).toBe('Nice to meet you!');
    expect(result.names.length).toBeGreaterThanOrEqual(9);
    expect(result.names.every(name => name === 'Summary')).toBe(true);
    expect(result.handles.length).toBeGreaterThanOrEqual(8);
    expect(result.handles.every(handle => handle === '@default')).toBe(true);
    expect(result.notificationPreviews).toEqual(['Nice to meet you!', 'Görselli gönderi', 'Gönder']);
    expect(result.namedComposer).toEqual(['Summary olarak yanıt verin...', 'Summary olarak yanıt verin']);
    expect(result.noScope).toBe('Reply as you...');
    expect(result.sameRaw).toBe(true);
    expect(result.chosenLabels).toEqual(['You', 'you', 'You', 'you'].map(name => [name, `${name} olarak yanıt verin...`, `${name} olarak yanıt verin`]));
    expect(result.anonComposer).toEqual(['SelfPlaceholder', 'SelfLabel']);
    expect(result.nested).toEqual([trDict['Reply to @${0}...'].replace('${0}', 'default'), 'SelfFixture default', 'Summary <b>$&']);
    expect(result.nestedNamed).toEqual([trDict['Reply to @${0} as ${1}'].replace('${0}', 'default').replace('${1}', () => 'you <b>$&'), 'Summary <b>$&']);
    expect(result.youReplyButton).toEqual({
        ariaLabel: '@you hesabına yanıt ver',
        title: 'Yanıtla',
        text: 'Yanıtla',
        ignored: true,
    });
    expect(result.youReplyButton.ariaLabel).not.toContain('@siz');
});

test('Scratchpad real renderers protect user text, reasoning, streaming, change reasons and user names while keeping fallbacks translatable (tr-tr)', async ({ page }) => {
    const trDict = await openSlicedRenderer(page, {
        '../public/scripts/notebooks/dom.js': ['h', 'append'],
        '../public/scripts/scratchpad/index.js': ['renderMessage', 'renderChangeCard'],
    }, 'tr-tr');
    expect(trDict.You).toBeTruthy();
    expect(trDict.You).not.toBe('You');
    expect(trDict.Post).toBe('Gönder');

    const result = await page.evaluate(() => {
        const { scope, dictionary } = window.renderHarness;
        let currentUserName = 'Summary';
        Object.assign(scope, {
            app: {
                source: { kind: 'general', key: 'general' },
                editing: null,
                foldedThinking: new Set(),
                openMenus: new Set(),
                imageAvailability: null,
                imageJobs: new Map(),
                imageErrors: new Map(),
            },
            sourceUserName: () => currentUserName,
            busyChanges: new Set(),
            assistantInfo: () => ({ id: 'miso', name: 'Miso' }),
            assistantPortrait: () => '/img/miso.png',
            replyPreview: message => message._preview,
            stageLabel: () => 'Thinking',
            iconButton: label => scope.h('button', { text: label }),
            renderReply: (_session, message) => scope.h('div', { class: 'mes_text', text: message.text }),
            renderAttachments: () => [],
            renderReplySwipes: () => null,
            renderMessageActions: () => document.createElement('div'),
            describeChange: () => 'Update field',
        });

        const session = { id: 's1', assistant: 'miso', settings: {} };
        const root = document.getElementById('root');
        const userNamed = scope.renderMessage(session, { id: 'm1', role: 'user', text: 'Line 1' }, { latest: false, retry: false });
        currentUserName = '';
        const userFallback = scope.renderMessage(session, { id: 'm2', role: 'user', text: 'Line 1' }, { latest: false, retry: false });
        const pendingAssistant = scope.renderMessage(session, { id: 'm3', role: 'assistant', state: 'pending', _preview: { reasoning: 'Line 1', text: 'Line 1' } }, { latest: true, retry: false });
        const savedAssistant = scope.renderMessage(session, { id: 'm4', role: 'assistant', reasoning: 'Line 1', text: 'Line 1' }, { latest: true, retry: false });
        const validChange = scope.renderChangeCard(session, { id: 'm4', proposals: {} }, { index: 0, change: { type: 'field', reason: 'Line 1' } });
        const invalidChange = scope.renderChangeCard(session, { id: 'm4', proposals: {} }, { index: 1, change: null, error: 'Post' });

        root.append(userNamed, userFallback, pendingAssistant, savedAssistant, validChange, invalidChange);
        window.localizeControls(root, dictionary);

        return {
            namedAuthor: userNamed.querySelector('.scratchpad-author span').textContent,
            namedUserText: userNamed.querySelector('p.scratchpad-plain').textContent,
            fallbackAuthor: userFallback.querySelector('.scratchpad-author span').textContent,
            pendingReasoning: pendingAssistant.querySelector('.scratchpad-reasoning p.scratchpad-plain').textContent,
            pendingStream: pendingAssistant.querySelector('p.scratchpad-stream').textContent,
            savedReasoning: savedAssistant.querySelector('.scratchpad-reasoning p.scratchpad-plain').textContent,
            validChangeReason: validChange.querySelector('p.scratchpad-change-reason').textContent,
            invalidChangeError: invalidChange.querySelector('p.scratchpad-change-reason').textContent,
        };
    });

    expect(result).toEqual({
        namedAuthor: 'Summary',
        namedUserText: 'Line 1',
        fallbackAuthor: trDict.You,
        pendingReasoning: 'Line 1',
        pendingStream: 'Line 1',
        savedReasoning: 'Line 1',
        validChangeReason: 'Line 1',
        invalidChangeError: 'Gönder',
    });
});

test('Scratchpad real renderers protect saved session names and web search sources while keeping generated session captions translatable (tr-tr)', async ({ page }) => {
    const trDict = await openSlicedRenderer(page, {
        '../public/scripts/notebooks/dom.js': ['h', 'append', 'clear'],
        '../public/scripts/scratchpad/index.js': ['renderOverview', 'renderChat', 'renderSessions'],
        '../public/scripts/scratchpad/web-search.js': ['safeWebUrl', 'renderWebSearchSources'],
    }, 'tr-tr');
    expect(trDict.Default).toBeTruthy();
    expect(trDict['New session with ${0}']).toBeTruthy();

    const result = await page.evaluate(() => {
        const { scope, dictionary } = window.renderHarness;
        const makeHost = () => {
            const overview = document.createElement('div');
            const overviewBar = document.createElement('div');
            const summary = document.createElement('div');
            const sessionsPanel = document.createElement('div');
            return {
                overview,
                overviewBar,
                summary,
                pinnedNote: null,
                panels: { sessions: sessionsPanel },
            };
        };

        let currentSession = { id: 's1', name: 'Default', assistant: 'miso', messages: [], updated: 1000 };
        const el = makeHost();
        Object.assign(scope, {
            DEFAULT_FEEDBACK_TONE: 'default',
            app: {
                source: { kind: 'general', key: 'general' },
                assistant: 'miso',
                overviewCollapsed: true,
                sessionQuery: '',
                bucket: { sessions: [currentSession] },
                el,
            },
            activeSession: () => currentSession,
            assistantInfo: () => ({ id: 'miso', name: 'Miso' }),
            assistantPortrait: () => '/img/miso.png',
            sessionAssistants: () => ['miso'],
            randomReplyEnabled: () => false,
            sharedFeedbackTone: () => 'default',
            feedbackToneLabel: () => '',
            contextSummary: () => 'Summary',
            currentSettings: () => ({ roundTable: false }),
            iconButton: label => scope.h('button', { text: label }),
            historyCount: () => 0,
            historyHeading: () => 'Change history',
            sessionSearchInput: () => document.createElement('input'),
            renderCleanup: () => null,
            sessionMatches: () => true,
            formatDate: () => 'now',
        });

        const root = document.getElementById('root');
        const savedBox = document.createElement('section');
        savedBox.id = 'saved';
        savedBox.append(el.overviewBar, el.summary, el.panels.sessions);
        scope.renderChat();
        scope.renderSessions();

        currentSession = null;
        const fallbackEl = makeHost();
        scope.app.el = fallbackEl;
        const fallbackBox = document.createElement('section');
        fallbackBox.id = 'fallback';
        fallbackBox.append(fallbackEl.overviewBar, fallbackEl.summary);
        scope.renderChat();

        const webDetails = scope.renderWebSearchSources({
            webSearch: {
                query: 'Default',
                sources: [
                    { title: 'Default', url: 'https://example.com/Default' },
                    { title: '', url: 'https://example.com/Source' },
                ],
            },
        });
        const webBox = document.createElement('section');
        webBox.id = 'web';
        webBox.append(webDetails);

        root.append(savedBox, fallbackBox, webBox);
        window.localizeControls(root, dictionary);

        const savedOverview = savedBox.querySelector('.scratchpad-overview-name');
        const savedSummary = el.summary.querySelector('span:first-child');
        const savedList = savedBox.querySelector('.scratchpad-session strong');
        const fallbackOverview = fallbackBox.querySelector('.scratchpad-overview-name');
        const fallbackSummary = fallbackEl.summary.querySelector('span:first-child');
        const sourceLinks = [...webBox.querySelectorAll('.scratchpad-web-source-list a')];
        const sourceUrls = [...webBox.querySelectorAll('.scratchpad-web-source-list small.scratchpad-web-url')];

        return {
            saved: {
                overview: { text: savedOverview.textContent.trim(), ignored: savedOverview.hasAttribute('data-i18n-ignore') },
                summary: { text: savedSummary.textContent.trim(), ignored: savedSummary.hasAttribute('data-i18n-ignore') },
                list: { text: savedList.textContent.trim(), ignored: savedList.hasAttribute('data-i18n-ignore') },
            },
            fallback: {
                overview: { text: fallbackOverview.textContent.trim(), ignored: fallbackOverview.hasAttribute('data-i18n-ignore') },
                summary: { text: fallbackSummary.textContent.trim(), ignored: fallbackSummary.hasAttribute('data-i18n-ignore') },
            },
            web: {
                links: sourceLinks.map(node => ({ text: node.textContent.trim(), ignored: node.hasAttribute('data-i18n-ignore') })),
                urls: sourceUrls.map(node => ({ text: node.textContent.trim(), ignored: node.hasAttribute('data-i18n-ignore') })),
            },
        };
    });

    const expectedFallback = trDict['New session with ${0}'].replace('${0}', 'Miso');
    expect(result).toEqual({
        saved: {
            overview: { text: 'Default', ignored: true },
            summary: { text: 'Default', ignored: true },
            list: { text: 'Default', ignored: true },
        },
        fallback: {
            overview: { text: expectedFallback, ignored: false },
            summary: { text: expectedFallback, ignored: false },
        },
        web: {
            links: [
                { text: 'Default', ignored: true },
                { text: 'https://example.com/Source', ignored: true },
            ],
            urls: [
                { text: 'https://example.com/Default', ignored: true },
                { text: 'https://example.com/Source', ignored: true },
            ],
        },
    });
});

test('TTS VoiceMapEntry keeps option values intact when German localises the disabled label (de-de)', async ({ page }) => {
    const deDict = await openSlicedRenderer(page, {
        '../public/scripts/extensions/tts/index.js': ['LOCALIZED_DISABLED_VOICE_LABELS', 'normalizeSavedVoiceId', 'VoiceMapEntry'],
    }, 'de-de');
    expect(deDict.disabled).toBe('deaktiviert');

    const result = await page.evaluate(() => {
        const { scope, dictionary } = window.renderHarness;
        let voiceMapUpdates = 0;
        Object.assign(scope, {
            DEFAULT_VOICE_MARKER: '[Default Voice]',
            DISABLED_VOICE_MARKER: 'disabled',
            sanitizeId: input => String(input).replace(/[^a-zA-Z0-9_-]/g, '_'),
            updateVoiceMap: () => { voiceMapUpdates += 1; },
        });

        const voices = [{ name: 'Voice A' }];
        const recoveredGerman = scope.normalizeSavedVoiceId('deaktiviert', voices);
        const recoveredAllLocales = ['معطّل', '已停用', 'uitgeschakeld', 'deaktiviert', 'óvirkt', 'disabilitato', '비활성화됨', 'deshabilitado', 'вимкнено', 'đã tắt']
            .map(label => scope.normalizeSavedVoiceId(label, voices));
        const realVoice = scope.normalizeSavedVoiceId('Voice A', voices);
        const realProviderNamedDeaktiviert = scope.normalizeSavedVoiceId('deaktiviert', [{ name: 'deaktiviert' }]);
        const markerValues = [
            scope.normalizeSavedVoiceId('disabled', voices),
            scope.normalizeSavedVoiceId('[Default Voice]', voices),
        ];

        document.getElementById('root').innerHTML = '<div id="tts_voicemap_block"></div>';
        const alice = new scope.VoiceMapEntry('Alice', recoveredGerman);
        const defaultEntry = new scope.VoiceMapEntry('[Default Voice]', 'disabled');
        alice.addUI(voices);
        defaultEntry.addUI(voices);

        window.localizeControls(document.getElementById('root'), dictionary);

        const aliceOptions = [...alice.selectElement[0].options].map(option => ({ value: option.value, text: option.textContent.trim() }));
        const defaultOptions = [...defaultEntry.selectElement[0].options].map(option => ({ value: option.value, text: option.textContent.trim() }));
        const aliceInitialVal = alice.selectElement.val();
        const defaultInitialVal = defaultEntry.selectElement.val();

        alice.selectElement.val('Voice A').trigger('change');
        alice.selectElement.val('disabled').trigger('change');
        defaultEntry.selectElement.trigger('change');

        return {
            recoveredGerman,
            recoveredAllLocales,
            realVoice,
            realProviderNamedDeaktiviert,
            markerValues,
            aliceOptions,
            defaultOptions,
            aliceInitialVal,
            defaultInitialVal,
            aliceVoiceIdAfterChange: alice.voiceId,
            defaultVoiceIdAfterChange: defaultEntry.voiceId,
            voiceMapUpdates,
        };
    });

    expect(result).toEqual({
        recoveredGerman: 'disabled',
        recoveredAllLocales: Array(10).fill('disabled'),
        realVoice: 'Voice A',
        realProviderNamedDeaktiviert: 'deaktiviert',
        markerValues: ['disabled', '[Default Voice]'],
        aliceOptions: [
            { value: '[Default Voice]', text: '[Standardstimme]' },
            { value: 'disabled', text: 'deaktiviert' },
            { value: 'Voice A', text: 'Voice A' },
        ],
        defaultOptions: [
            { value: 'disabled', text: 'deaktiviert' },
            { value: 'Voice A', text: 'Voice A' },
        ],
        aliceInitialVal: 'disabled',
        defaultInitialVal: 'disabled',
        aliceVoiceIdAfterChange: 'disabled',
        defaultVoiceIdAfterChange: 'disabled',
        voiceMapUpdates: 3,
    });
});

test('M102a localises ja-jp Lorebook 12-entry tooltip and tr-tr Pawthfinder per-row diagnostics DOM cleanly', async ({ page }) => {
    const readJson = async rel => JSON.parse(await readFile(new URL(rel, import.meta.url), 'utf8'));
    const [jaBase, jaSupp, trBase, trSupp, enCat] = await Promise.all([
        readJson('../public/locales/ja-jp.json'),
        readJson('../public/locales/neconyan/ja-jp.json'),
        readJson('../public/locales/tr-tr.json'),
        readJson('../public/locales/neconyan/tr-tr.json'),
        readJson('../public/locales/neconyan/en.json'),
    ]);

    const { assembleLocaleData } = await import('../public/scripts/locale-assembly.js');
    const jaDict = assembleLocaleData({ base: jaBase, supplement: jaSupp, catalogue: enCat }).dictionary;
    const trLocale = assembleLocaleData({ base: trBase, supplement: trSupp, catalogue: enCat });

    const loreSource = await readFile(new URL('../public/scripts/neconyan-lorebook-tokens.js', import.meta.url), 'utf8');
    const uiL10nSource = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');

    const titleFnMatch = loreSource.match(/export function tokenFootprintTitle[\s\S]*?\n}/);
    const formatFnMatch = loreSource.match(/export function formatTokenCount[\s\S]*?\n}/);
    expect(titleFnMatch && formatFnMatch).toBeTruthy();

    await page.setContent(`
        <main id="root">
            <button id="neco-lore-token-meter" type="button">~240</button>
            <div id="pf--diagnostics-output"></div>
        </main>
    `);
    await page.addScriptTag({ type: 'module', content: `${uiL10nSource}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');

    const jaTitle = await page.evaluate(([dict, formatCode, titleCode]) => {
        const formatTokenCount = new Function(`return (${formatCode.replace(/^export /, '')});`)();
        const tokenFootprintTitle = new Function('formatTokenCount', `return (${titleCode.replace(/^export /, '')});`)(formatTokenCount);
        const btn = document.getElementById('neco-lore-token-meter');
        btn.title = tokenFootprintTitle({
            items: Array.from({ length: 12 }, (_, idx) => ({ uid: String(idx), tokens: 20 })),
            total: 240,
            budget: null,
            usage: null,
            overBudget: false,
        });
        window.localizeControls(btn, dict);
        return btn.getAttribute('title');
    }, [jaDict, formatFnMatch[0], titleFnMatch[0]]);

    expect(jaTitle).toBe('常時有効: ~240トークン（12件のエントリー） クリックして確認。');

    const diagSource = await readFile(new URL('../public/scripts/extensions/in-chat-agents/pathfinder/diagnostics.js', import.meta.url), 'utf8');
    const sliceFn = name => {
        const m = diagSource.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`, 'm'));
        expect(m, `function ${name}`).toBeTruthy();
        return m[0];
    };
    const diagHelpers = [
        sliceFn('translate'),
        sliceFn('formatZeroSelectionSummary'),
        sliceFn('formatInjectedSummary'),
        sliceFn('getPipelineStageSummary'),
    ].join('\n');
    const formatSource = await readFile(new URL('../public/scripts/localization-format.js', import.meta.url), 'utf8');
    await page.addScriptTag({ type: 'module', content: `${formatSource}\nwindow.localeFormat = { formatLocalizedCount, formatLocaleSlots };` });
    await page.waitForFunction(() => Boolean(window.localeFormat));

    const trResult = await page.evaluate(([dict, scoped, helpersCode]) => {
        globalThis.SillyTavern = {
            getContext: () => ({
                translate: (text, key = null) => (key && Object.hasOwn(scoped, key) ? scoped[key] : (dict[text] ?? text)),
            }),
        };
        const api = new Function('formatLocalizedCount', 'formatLocaleSlots',
            `${helpersCode}\nreturn { formatZeroSelectionSummary, formatInjectedSummary, getPipelineStageSummary };`)(
            window.localeFormat.formatLocalizedCount, window.localeFormat.formatLocaleSlots,
        );

        const renderRows = results => {
            const output = document.getElementById('pf--diagnostics-output');
            output.textContent = '';
            const frag = document.createDocumentFragment();
            for (const [key, value] of Object.entries(results)) {
                const label = document.createElement('span');
                label.className = 'pf-diag-label';
                label.textContent = key;
                const message = document.createElement('span');
                message.className = 'pf-diag-msg';
                message.textContent = value.message;
                frag.append(
                    document.createTextNode(`${value.ok ? '✓' : '✗'} `),
                    label,
                    document.createTextNode(': '),
                    message,
                    document.createTextNode('\n'),
                );
            }
            output.append(frag);
            window.localizeControls(output, dict);
            return [...output.querySelectorAll('.pf-diag-msg')].map(node => node.textContent);
        };

        const zeroMsg = api.formatZeroSelectionSummary(
            'default',
            5,
            api.getPipelineStageSummary([
                { promptId: 'lore', entriesFound: 0 },
                { promptId: 'rank', entriesFound: 1 },
            ]),
        );
        const injectedMsg = api.formatInjectedSummary('default', 3, 5);

        return {
            zeroRows: renderRows({ 'Pipeline Mode': { ok: true, message: zeroMsg } }),
            injectedRows: renderRows({ 'Pipeline Mode': { ok: true, message: injectedMsg } }),
        };
    }, [trLocale.dictionary, trLocale.scoped, diagHelpers]);

    expect(trResult.zeroRows).toEqual([
        'Etkin (default ardışık düzen). Son çalıştırma 5 aday arasından 0 girdi döndürdü. Aşamalar: lore: 0 girdi; rank: 1 girdi.',
    ]);
    expect(trResult.injectedRows).toEqual([
        'Etkin (default ardışık düzen). Son çalıştırma 5 aday arasından 3 girdi ekledi.',
    ]);
});

test('Dialogue Colors showUndoToast renders escaped message and undo prompt in separate spans across German and Turkish', async ({ page }) => {
    const uiLocalizationSource = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    const historySource = await readFile(new URL('../public/scripts/extensions/third-party/sillytavern-character-colors/src/history.js', import.meta.url), 'utf8');
    const escapeMatch = historySource.match(/^const escapeToastHtml = [^]*?;\n/m);
    const showMatch = historySource.match(/^export function showUndoToast\([^]*?^\}\n?/m);
    expect(escapeMatch?.[0]).toBeTruthy();
    expect(showMatch?.[0]).toBeTruthy();

    const deDict = await mergedDictionary('de-de');
    const trDict = await mergedDictionary('tr-tr');

    await page.setContent('<div id="toast-container"></div>');
    await page.addScriptTag({ type: 'module', content: `${uiLocalizationSource}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');

    const result = await page.evaluate(([escapeCode, showCode, dictionaries]) => {
        const settings = { disableToasts: false };
        const undo = () => {};
        const toastrCalls = [];
        const toastr = {
            info(html, title, options) {
                toastrCalls.push({ html, title, options });
                const toastEl = document.createElement('div');
                toastEl.className = 'toast toast-info';
                const titleEl = document.createElement('div');
                titleEl.className = 'toast-title';
                titleEl.textContent = title;
                const msgEl = document.createElement('div');
                msgEl.className = 'toast-message';
                msgEl.innerHTML = html;
                toastEl.append(titleEl, msgEl);
                document.getElementById('toast-container').replaceChildren(toastEl);
            },
        };
        const showUndoToast = new Function(
            'settings',
            'toastr',
            'undo',
            `${escapeCode}\n${showCode.replace(/^export /, '')}\nreturn showUndoToast;`,
        )(settings, toastr, undo);

        showUndoToast('Recolored 3 messages.', () => {});
        window.localizeControls(document.getElementById('toast-container'), dictionaries.de);
        const deSpans = [...document.querySelectorAll('#toast-container .toast-message span')].map(el => el.textContent);
        const deTitle = document.querySelector('#toast-container .toast-title').textContent;

        showUndoToast('Cleaned 3 messages (2 swipes).', () => {});
        window.localizeControls(document.getElementById('toast-container'), dictionaries.tr);
        const trSpans = [...document.querySelectorAll('#toast-container .toast-message span')].map(el => el.textContent);
        const trTitle = document.querySelector('#toast-container .toast-title').textContent;

        showUndoToast('Deleted <script> & "quotes" \'here\'.', () => {});
        const escapedHtml = toastrCalls.at(-1).html;

        return {
            deSpans,
            deTitle,
            trSpans,
            trTitle,
            escapedHtml,
            escapeHtmlFlag: toastrCalls[0].options.escapeHtml,
        };
    }, [escapeMatch[0], showMatch[0], { de: deDict, tr: trDict }]);

    expect(result).toEqual({
        deSpans: ['3 Nachrichten umgefärbt.', 'Zum Rückgängigmachen auf diese Meldung klicken.'],
        deTitle: deDict['Undo Available'],
        trSpans: ['3 mesajdan renk işaretleri kaldırıldı (2 alternatif yanıt).', 'Geri almak için bu bildirime tıklayın.'],
        trTitle: trDict['Undo Available'],
        escapedHtml: '<span class="dc-undo-message">Deleted &lt;script&gt; &amp; &quot;quotes&quot; &#39;here&#39;.</span> <span>Click this toast to undo.</span>',
        escapeHtmlFlag: false,
    });
});

async function openRoutedM104App(page, lang, { stubModules = {}, documents = {}, extraDictionary = {}, origin = 'http://m104.test' } = {}) {
    const localeData = await assembledLocale(lang);
    Object.assign(localeData.dictionary, extraDictionary);
    const publicDir = path.join(repoRoot, 'public');
    const contentType = p => p.endsWith('.html') ? 'text/html; charset=utf-8'
        : p.endsWith('.json') ? 'application/json; charset=utf-8'
            : 'text/javascript; charset=utf-8';
    const i18nStub = `
        import { localizeString } from '/scripts/ui-localization.js';
        const localeData = ${JSON.stringify(localeData)};
        export const getCurrentLocale = () => ${JSON.stringify(lang)};
        export function translate(text, key = null) {
            const k = key || text;
            const table = k.startsWith('scoped.') ? localeData.scoped : localeData.dictionary;
            return table?.[k] || text;
        }
        export function t(strings, ...values) {
            const raw = strings.reduce((acc, s, i) => acc + s + (values[i] !== undefined ? '\${' + i + '}' : ''), '');
            return translate(raw).replace(/\\$\\{(\\d+)\\}/g, (_m, idx) => values[idx]);
        }
        export function localizeMessage(text) {
            return localizeString(text, localeData.dictionary);
        }
    `;
    await page.route(`${origin}/**`, async route => {
        const url = new URL(route.request().url());
        if (documents[url.pathname]) {
            return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: documents[url.pathname] });
        }
        if (url.pathname === '/scripts/i18n.js') {
            return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: i18nStub });
        }
        if (stubModules[url.pathname]) {
            return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: stubModules[url.pathname] });
        }
        if (url.pathname.startsWith('/scripts/') || url.pathname.startsWith('/locales/')) {
            const resolved = path.resolve(publicDir, '.' + decodeURIComponent(url.pathname));
            if (!resolved.startsWith(publicDir + path.sep)) return route.abort();
            return route.fulfill({ status: 200, contentType: contentType(resolved), path: resolved });
        }
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<main id="root"></main>' });
    });
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    return localeData;
}

// Story Studio's writing box and variations reach the whole app through these three files, which a bare page can't load.
const storyAppStubModules = {
    '/scripts/popup.js': 'export class Popup {}',
    '/scripts/RossAscends-mods.js': 'export const shouldSendOnEnter = () => false;',
    '/scripts/manual-swipe.js': 'export const appendManualSwipe = () => {}; export const selectManualSwipe = () => {};',
};

const toolTourStubModules = {
    '/scripts/neconyan-assistant-art.js': 'export const getAssistantIconSrc = a => `/img/${a}.png`;',
    '/scripts/neconyan-page-intro.js': 'export function createPageIntro(key, kicker, description, launch) { const d = document.createElement("div"); d.className = "neconyan-tool-page-intro"; d.dataset.key = key; d.append(kicker, " ", description, launch); return d; }',
    '/scripts/neconyan-tour-invitations.js': 'export const TOOL_TOUR_INVITE_PREFIX = "tool_"; export const LOREBOOK_TOUR_INVITE_KEY = "lb"; export function addTourInvitationDismiss() {} export function dismissTourInvitation() {}',
};

test('L10N-48 & L10N-52: tool and lorebook tours translate macro paragraphs and dynamic speaker headings (tr-tr)', async ({ page }) => {
    await openRoutedM104App(page, 'tr-tr', { stubModules: toolTourStubModules });
    const result = await page.evaluate(async () => {
        const toolTour = await import('/scripts/neconyan-tool-tour.js');
        const loreTour = await import('/scripts/neconyan-lorebook-tour.js');
        const root = document.getElementById('root');
        const heading = document.createElement('div');
        root.append(heading);
        toolTour.mountToolPage('connections', heading, root);
        const launch = heading.querySelector('.neconyan-tool-tour-button');
        const inviteStrong = heading.querySelector('.neconyan-tool-tour-invite strong');
        const connectionsMeta = {
            ariaLabel: launch.getAttribute('aria-label'),
            title: launch.getAttribute('title'),
            invite: inviteStrong.textContent,
        };
        toolTour.startToolTour('connections', root);
        const connectionsSpeaker = document.querySelector('.neconyan-tool-tour-speaker').textContent;
        toolTour.endToolTour({ restoreFocus: false });

        toolTour.startToolTour('macro-enhanced', root);
        const macroBody = [...document.querySelectorAll('.neconyan-tool-tour-body p')].map(p => p.textContent).join('\n');
        toolTour.endToolTour({ restoreFocus: false });

        const overridesStep = loreTour.getLorebookTourSteps({ hasBooks: true, hasEntries: true }).find(s => s.id === 'overrides');
        const loreTranslated = loreTour.translateLorebookTourCopy(overridesStep.body);
        return { connectionsMeta, connectionsSpeaker, macroBody, loreTranslated };
    });

    expect(result.connectionsMeta).toEqual({
        ariaLabel: 'Nori ile Bağlantılar turunu başlat',
        title: 'Bağlantılar boyunca rehberli bir gezinti',
        invite: 'Bağlantılar için yeni misiniz?',
    });
    expect(result.connectionsSpeaker).toBe('Nori ile Bağlantılar turu');
    expect(result.macroBody).toContain('Macro, {{char}} gibi çift süslü parantez içindeki kısa bir yönergedir.');
    expect(result.loreTranslated).toContain('**Outlet Adı**, **Outlet** konumu için çıkış adını belirler: bir isteme {{outlet::Name}} yazarsanız girdi orada görünür.');
});

test('L10N-51: Scratchpad BugReportError messages translate on render (tr-tr)', async ({ page }) => {
    const { dictionary } = await openRoutedM104App(page, 'tr-tr', {
        stubModules: { '/scripts/utils.js': 'export async function copyText() {}' },
    });
    const rendered = await page.evaluate(async dict => {
        const { splitBugReports } = await import('/scripts/scratchpad/bug-report.js');
        const { renderBugReportCard } = await import('/scripts/scratchpad/source-findings.js');
        const { localizeControls } = await import('/scripts/ui-localization.js');
        const reply = [
            '```neconyan-bug-report\n[]\n```',
            '```neconyan-bug-report\n{"summary":"x"}\n```',
            '```neconyan-bug-report\n{"title":"Broken"}\n```',
        ].join('\n');
        const root = document.getElementById('root');
        for (const part of splitBugReports(reply)) {
            if (part.type === 'bug-report') root.append(renderBugReportCard(part));
        }
        localizeControls(root, dict);
        return [...root.querySelectorAll('.scratchpad-muted[role="status"]')].map(node => node.textContent);
    }, dictionary);

    expect(rendered).toEqual([
        dictionary['This bug report draft is not a JSON object.'],
        dictionary['This bug report draft has no title.'],
        dictionary['This bug report draft does not say what went wrong.'],
    ]);
});

test('L10N-52: In-Chat Agents #ica--scope-description translates cleanly across scopes (tr-tr, ko-kr)', async ({ page }) => {
    for (const [lang, expectedAll, expectedGroup] of [
        ['tr-tr', 'Ajan anahtarları tüm sohbetler için geçerlidir. Bir ajanı son yanıtında çalıştırmak için bir sohbet açın.', 'Ajan anahtarları grup sohbetleri için geçerlidir.'],
        ['ko-kr', '에이전트 스위치는 모든 채팅에 적용돼요. 최근 답변에 에이전트를 실행하려면 채팅을 열어 주세요.', '에이전트 스위치는 그룹 채팅에 적용돼요.'],
    ]) {
        await openSlicedRenderer(page, {
            '../public/scripts/extensions/in-chat-agents/index.js': ['updateAgentOverview'],
        }, lang);
        const result = await page.evaluate(() => {
            const { scope } = window.renderHarness;
            const root = document.getElementById('root');
            root.innerHTML = '<span id="ica--agent-count"></span><span id="ica--companion-count"></span><span id="ica--run-status"></span><span id="ica--scope-description"></span>';
            let settings = { enabled: true, separateRecentChats: false };
            let lastIdx = -1;
            let scopeLabel = 'Group chats';
            Object.assign(scope, {
                getCurrentChatId: () => 'chat1',
                isAgentEnabledForCurrentScope: () => false,
                isCompanionAgent: () => false,
                isAgentGenerationActive: () => false,
                areAgentsGloballyEnabled: () => true,
                getGlobalSettings: () => settings,
                getAgentChatScopeLabel: () => scopeLabel,
                getLastAssistantMessageIndex: () => lastIdx,
                isCurrentAgentWorkspace: () => true,
                lastManualRunFeedback: null,
                agentLibraryLoading: false,
                agentLibraryReady: true,
                updatePathfinderStatusLine() {},
            });
            scope.updateAgentOverview([]);
            const allNoReply = document.getElementById('ica--scope-description').textContent;
            settings = { enabled: true, separateRecentChats: true };
            lastIdx = 1;
            scope.updateAgentOverview([]);
            const groupWithReply = document.getElementById('ica--scope-description').textContent;
            return { allNoReply, groupWithReply };
        });
        expect(result.allNoReply).toBe(expectedAll);
        expect(result.groupWithReply).toBe(expectedGroup);
    }
});

test('L10N-52: Story Mode word count localises via scoped keys while keeping ordinary prose untouched (tr-tr, ko-kr)', async ({ page }) => {
    for (const [lang, singular, plural] of [
        ['tr-tr', '1\u00a0kelime', '2\u00a0kelime'],
        ['ko-kr', '1\u00a0단어', '2\u00a0단어'],
    ]) {
        const { dictionary } = await openRoutedM104App(page, lang, {
            stubModules: {
                ...storyAppStubModules,
                '/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js': `
                    export const isBusy = () => false;
                    export const isEnabled = () => true;
                    export const canUndo = () => false;
                    export const canRedo = () => false;
                    export const isBlankStory = () => false;
                    export const storyRetryAvailability = () => ({ available: false, reason: '' });
                    export const ctx = () => ({ chat: [{ name: 'Writer', is_user: false, mes: 'word '.repeat(globalThis.__storyWords ?? 0) }] });
                    export const toast = () => {};
                `,
            },
        });
        const result = await page.evaluate(async dict => {
            const { mountBar, refreshBar } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/ui.js');
            const { localizeControls } = await import('/scripts/ui-localization.js');
            const root = document.getElementById('root');
            root.innerHTML = '<div id="send_form"><div id="nonQRFormItems"></div></div><p id="prose">Famous last words</p>';
            const bar = mountBar();
            bar.hidden = false;

            globalThis.__storyWords = 1;
            refreshBar();
            localizeControls(root, dict);
            const one = document.getElementById('sbstory-words').textContent;

            globalThis.__storyWords = 2;
            refreshBar();
            localizeControls(root, dict);
            const two = document.getElementById('sbstory-words').textContent;

            return { one, two, prose: document.getElementById('prose').textContent };
        }, dictionary);

        expect(result.one).toBe(singular);
        expect(result.two).toBe(plural);
        expect(result.prose).toBe('Famous last words');
    }
});

test('L10N-SCOPED-COUNT-PLURALS: Story Mode selects Arabic one, few and neutral count frames', async ({ page }) => {
    await openRoutedM104App(page, 'ar-sa', {
        stubModules: {
            ...storyAppStubModules,
            '/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js': `
                export const isBusy = () => false;
                export const isEnabled = () => true;
                export const canUndo = () => false;
                export const canRedo = () => false;
                export const isBlankStory = () => false;
                export const storyRetryAvailability = () => ({ available: false, reason: '' });
                export const ctx = () => ({ chat: [{ name: 'Writer', is_user: false, mes: 'word '.repeat(globalThis.__storyWords ?? 0) }] });
                export const toast = () => {};
            `,
        },
    });
    const counts = [0, 1, 2, 3, 10, 11, 100, 250];
    const result = await page.evaluate(async values => {
        const { mountBar, refreshBar } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/ui.js');
        document.getElementById('root').innerHTML = '<div id="send_form"><div id="nonQRFormItems"></div></div>';
        globalThis.__storyWords = 0;
        mountBar().hidden = false;
        const read = () => values.map(count => {
            globalThis.__storyWords = count;
            refreshBar();
            return document.getElementById('sbstory-words').textContent;
        });
        const standard = read();
        const original = Intl.PluralRules;
        try {
            Intl.PluralRules = undefined;
            return { standard, unavailable: read() };
        } finally {
            Intl.PluralRules = original;
        }
    }, counts);
    const digits = await page.evaluate(values => values.map(value => value.toLocaleString('ar-sa')), counts);
    const neutral = n => `عدد الكلمات:\u00a0${n}`;
    expect(result.standard).toEqual([
        neutral(digits[0]), `${digits[1]}\u00a0كلمة`, neutral(digits[2]), `${digits[3]}\u00a0كلمات`, `${digits[4]}\u00a0كلمات`,
        neutral(digits[5]), neutral(digits[6]), neutral(digits[7]),
    ]);
    expect(result.unavailable).toEqual(counts.map((count, i) => count === 1 ? `${digits[i]}\u00a0كلمة` : neutral(digits[i])));
});

for (const [lang, single, first, continuation, tooltip] of [
    ['en', 'Copy thoughts', 'Copy thoughts for passage 1', 'Copy thoughts for continuation 1', 'Copy this thought'],
    ['tr-tr', 'Fixture: copy thoughts', 'Fixture: copy thoughts for first passage', 'Fixture: copy thoughts for continuation 1', 'Bu düşünceyi kopyala'],
]) {
    test(`Story Mode labels reasoning-copy buttons by the full action (${lang})`, async ({ page, context }) => {
        const origin = 'https://m104.test';
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
        const { dictionary } = await openRoutedM104App(page, lang, {
            origin,
            extraDictionary: {
                'Copy ${0}': 'Unexpected generic ${0}',
                ...(lang === 'tr-tr' ? {
                    'Copy thoughts': 'Fixture: copy thoughts',
                    'Copy thoughts for passage 1': 'Fixture: copy thoughts for first passage',
                    'Copy thoughts for continuation ${0}': 'Fixture: copy thoughts for continuation ${0}',
                } : {}),
            },
            stubModules: {
                ...storyAppStubModules,
                '/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js': `
                    export const getMessageReasonings = message => message;
                    export const toast = () => {};
                    export const ctx = () => ({
                        copyText: text => navigator.clipboard.writeText(text),
                        POPUP_TYPE: { DISPLAY: 0 },
                        Popup: class {
                            constructor(content) {
                                this.dlg = document.createElement('dialog');
                                this.closeButton = document.createElement('button');
                                this.dlg.append(content, this.closeButton);
                            }
                            show() { document.getElementById('root').replaceChildren(this.dlg); this.dlg.showModal(); }
                        },
                    });
                `,
            },
        });
        const showThoughts = reasonings => page.evaluate(async ({ dictionary, reasonings }) => {
            const { openThinkingDialog } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/ui.js');
            const { localizeControls } = await import('/scripts/ui-localization.js');
            await openThinkingDialog(reasonings.map(text => ({ text })));
            localizeControls(document.getElementById('root'), dictionary);
        }, { dictionary, reasonings });
        const dialog = page.getByRole('dialog');
        const copy = name => dialog.getByRole('button', { name, exact: true });
        const reasoning = dialog.locator('.sbstory-thought-text');
        await showThoughts(['Notes']);
        await expect(copy(single)).toBeVisible();
        await expect(reasoning).toHaveText('Notes');
        await dialog.evaluate(element => element.close());

        await showThoughts(['Notes', 'Default']);
        await expect(copy(first)).toBeVisible();
        await expect(copy(continuation)).toBeVisible();
        await expect(copy(continuation)).toHaveAttribute('title', tooltip);
        await expect(reasoning).toHaveText(['Notes', 'Default']);
        await page.evaluate(() => window.navigator.clipboard.writeText('Before copying the continuation'));
        await copy(continuation).click();
        await expect.poll(() => page.evaluate(() => window.navigator.clipboard.readText())).toBe('Default');
    });
}

for (const { lang, draft, draftBold, done, doneBold } of [
    {
        lang: 'en',
        draft: [
            'Describe the change in plain words, such as hide anything between asterisks. Pick where to save it and which Connection writes it: your current connection, or any profile you saved on the Connections page.',
            'Draft rule opens the editor and shows what the model’s rule does. Press Save to keep it.',
        ],
        draftBold: ['hide anything between asterisks', 'Connection', 'Connections', 'Draft rule', 'Save'],
        done: 'Describe a rule at the top of the page or start with a recipe in the editor. Try it on the latest chat message or an example before saving. Press Tour to see these steps again.',
        doneBold: 'Tour',
    },
    {
        lang: 'tr-tr',
        draft: [
            'Değişikliği düz sözcüklerle anlatın, örneğin yıldızlar arasındaki her şeyi gizle. Nereye kaydedileceğini ve hangi Bağlantının yazacağını seçin: geçerli bağlantınız veya Bağlantılar sayfasında kaydettiğiniz herhangi bir profil.',
            'Kural taslağı oluştur düzenleyiciyi açar ve modelin kuralının ne yaptığını gösterir. Saklamak için Kaydet düğmesine basın.',
        ],
        draftBold: ['yıldızlar arasındaki her şeyi gizle', 'Bağlantı', 'Bağlantılar', 'Kural taslağı oluştur', 'Kaydet'],
        done: 'Sayfanın üstünde bir kural anlatın veya düzenleyicide bir tarifle başlayın. Kaydetmeden önce son sohbet mesajında veya bir örnek üzerinde deneyin. Bu adımları yeniden görmek için Tur düğmesine basın.',
        doneBold: 'Tur',
    },
]) {
    test(`Regex tour preview paragraphs render with their bold controls (${lang})`, async ({ page }) => {
        await openRoutedM104App(page, lang, { stubModules: toolTourStubModules });
        await page.evaluate(async () => {
            const { mountToolPage } = await import('/scripts/neconyan-tool-tour.js');
            const root = document.getElementById('root');
            root.innerHTML = '<div id="heading"></div><div class="regex_ai_page">Draft rule</div>';
            mountToolPage('regex', root.querySelector('#heading'), root);
        });
        await page.locator('#heading .neconyan-tool-tour-button').click();

        const card = page.locator('#neconyan-tool-tour');
        const paragraphs = card.locator('.neconyan-tool-tour-body p');
        const bold = paragraphs.locator('strong');
        const next = card.locator('[data-tool-tour-next]');
        await expect(card).toHaveAttribute('data-step', 'welcome');
        await next.click();
        await expect(card).toHaveAttribute('data-step', 'draft');
        await expect(paragraphs.first()).toBeVisible();
        await expect(paragraphs.last()).toBeVisible();
        await expect(paragraphs).toHaveText(draft);
        await expect(bold).toHaveText(draftBold);
        for (const step of ['new', 'editor', 'filter', 'bulk', 'global', 'preset', 'scoped', 'presets', 'done']) {
            await next.click();
            await expect(card).toHaveAttribute('data-step', step);
        }
        await expect(paragraphs).toBeVisible();
        await expect(paragraphs).toHaveText(done);
        await expect(bold).toHaveText(doneBold);
    });
}

test('L10N-IS-LISTFORMAT-OR: Icelandic list literals handle native, English ICU and missing Intl', async ({ page }) => {
    await openRoutedM104App(page, 'is-is');
    const result = await page.evaluate(async () => {
        const { formatLocalizedList } = await import('/scripts/localization-format.js');
        const { translate } = await import('/scripts/i18n.js');
        const native = Intl.ListFormat;
        // The items themselves can contain words from another language.
        const items = ['and', 'or', 'Hátt'];
        const read = () => ['conjunction', 'disjunction'].map(type => Array.from({ length: 4 }, (_, length) =>
            formatLocalizedList(items.slice(0, length), 'is-is', type, () => translate('', type === 'conjunction' ? 'and' : 'or'))));
        const standard = read();
        try {
            Intl.ListFormat = class LegacyIcelandicListFormat {
                constructor(_locale, options) { this.formatter = new native('en', options); }
                resolvedOptions() { return { locale: 'is-IS' }; }
                formatToParts(values) { return this.formatter.formatToParts(values); }
            };
            const wrongLiterals = read();
            Intl.ListFormat = class FallbackListFormat extends Intl.ListFormat {
                resolvedOptions() { return { locale: 'en-GB' }; }
            };
            const wrongLocale = read();
            Intl.ListFormat = undefined;
            const unavailable = read();
            const noTranslation = formatLocalizedList(items, 'is-is', 'conjunction', () => '');
            return { standard, wrongLiterals, wrongLocale, unavailable, noTranslation };
        } finally {
            Intl.ListFormat = native;
        }
    });
    const expected = [
        ['', 'and', 'and og or', 'and, or og Hátt'],
        ['', 'and', 'and eða or', 'and, or eða Hátt'],
    ];
    expect(result).toEqual({
        standard: expected, wrongLiterals: expected, wrongLocale: expected, unavailable: expected, noTranslation: 'and, or, Hátt',
    });
});

test('L10N-52: Meower sessionBar translates generated default timelines while keeping user-named Timeline verbatim (tr-tr)', async ({ page }) => {
    await openSlicedRenderer(page, {
        '../public/scripts/extensions/third-party/Neconyan-Hopper/src/ui.js': ['el', 'icon', 'hostTag', 'translate', 'sessionDisplayName', 'button', 'sessionBar'],
    }, 'tr-tr');
    const options = await page.evaluate(() => {
        const { scope, dictionary, t, translate } = window.renderHarness;
        globalThis.SillyTavern = { getContext: () => ({ t, translate }) };
        Object.assign(scope, {
            searchOpen: false,
            state: { session: { id: 's0' }, timelineSearch: '' },
            api: {
                listPersonas: () => [],
                listSessions: () => [
                    { id: 's0', name: 'Timeline', defaultNameIndex: 0, personaId: 'missing' },
                    { id: 's2', name: 'Timeline 2', defaultNameIndex: 2, personaId: 'missing' },
                    { id: 'su0', name: 'Timeline', personaId: 'missing' },
                    { id: 'su2', name: 'Timeline 2', personaId: 'missing' },
                    { id: 'sd', name: 'Default', personaId: 'missing' },
                ],
            },
        });
        const root = document.getElementById('root');
        root.append(scope.sessionBar());
        window.localizeControls(root, dictionary);
        return [...root.querySelectorAll('.sbtw-session-select option')].map(o => o.textContent);
    });
    expect(options).toEqual([
        'Zaman çizelgesi · Atanmamış',
        'Zaman çizelgesi 2 · Atanmamış',
        'Timeline · Atanmamış',
        'Timeline 2 · Atanmamış',
        'Default · Atanmamış',
    ]);
});

test('L10N-52: Connection Manager <None> option translates while custom profile names stay protected (tr-tr)', async ({ page }) => {
    await openSlicedRenderer(page, {
        '../public/scripts/extensions/connection-manager/index.js': ['renderConnectionProfiles'],
    }, 'tr-tr');
    const result = await page.evaluate(() => {
        const { scope, dictionary } = window.renderHarness;
        const profile = { id: 'p1', name: 'Default', fav: false };
        Object.assign(scope, {
            extension_settings: { connectionManager: { selectedProfile: '', profiles: [profile] } },
            getSortedProfiles: () => [profile],
            getSortedFolders: () => [],
            compareProfiles: () => 0,
            updateProfileDetails() {},
        });
        const select = document.createElement('select');
        document.getElementById('root').append(select);
        scope.renderConnectionProfiles(select);
        window.localizeControls(select, dictionary);
        return [...select.options].map(o => ({ value: o.value, text: o.textContent, ignored: o.hasAttribute('data-i18n-ignore') }));
    });
    expect(result).toEqual([
        { value: '', text: '<Hiçbiri>', ignored: false },
        { value: 'p1', text: 'Default', ignored: true },
    ]);
});

test('L10N-53: shipped 404 page localises via page-locale.js (tr-tr)', async ({ page }) => {
    const notFoundHtml = await readFile(path.join(repoRoot, 'default/content/errors/url-not-found.html'), 'utf8');
    await page.addInitScript(() => localStorage.setItem('language', 'tr-tr'));
    await openRoutedM104App(page, 'tr-tr', {
        documents: { '/nonexistent-m104-route': notFoundHtml },
    });
    await page.goto('http://m104.test/nonexistent-m104-route', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe('tr-tr');
    expect(await page.title()).toBe('Bulunamadı');
    await expect(page.locator('h1')).toHaveText('Bulunamadı');
    await expect(page.locator('p')).toHaveText('Bu sayfa mevcut değil. Adreste yazım hatası olup olmadığını kontrol edin veya ana Neconyan sayfasına geri dönün.');
});

test('L10N-56: server crash notice and report reader localise unclean-previous-exit cause (tr-tr)', async ({ page }) => {
    const { dictionary } = await openRoutedM104App(page, 'tr-tr');
    const k23 = 'The previous process ended without running its exit handler. The operating system did not supply a cause; power loss, forced termination and native failures cannot be distinguished.';
    const result = await page.evaluate(async cause => {
        await import('/scripts/crash-diagnostics.js');
        const { createServerCrashObserver } = await import('/scripts/crash-diagnostics-context.js');
        const { localizeMessage } = await import('/scripts/i18n.js');
        const responseBody = JSON.stringify({
            schema: 1,
            runId: 'run-m104',
            latest: { id: 'rep-m104', at: '2026-11-24T12:00:00Z', errorPreview: cause },
        });
        const observer = createServerCrashObserver({
            isAdmin: () => true,
            getAccount: () => 'admin',
            getRequestHeaders: () => ({}),
            refreshCsrfToken: async () => {},
            localizeMessage,
            fetchFn: async () => ({ ok: true, status: 200, text: async () => responseBody }),
        });
        observer.start();
        await new Promise(resolve => setTimeout(resolve, 25));
        const noticeText = document.querySelector('#neconyan-crash-notice p')?.textContent || '';
        observer.stop();

        const { openCrashReportReader } = await import('/scripts/crash-report-reader.js');
        let readerSummary = '';
        openCrashReportReader({
            browserReports: { reports: [{ id: 'srv-1', runtime: 'server', at: '2026-11-24T12:00:00Z', kind: 'unclean-previous-exit', summary: 'Unexpected server stop', error: { message: cause } }] },
            selectedReportId: 'srv-1',
            localizeMessage,
            popup: content => {
                readerSummary = content.querySelector('[role="status"]')?.textContent || '';
                return { close() {} };
            },
        });
        return { noticeText, readerSummary };
    }, k23);

    expect(result.noticeText).toContain(dictionary[k23]);
    expect(result.readerSummary).toContain(dictionary[k23]);
});

test('Meower Follow button isolates ko-kr social Follow from the OpenAI instruction fragment', async ({ page }) => {
    await openSlicedRenderer(page, {
        '../public/scripts/localization-format.js': ['formatLocaleSlots'],
        '../public/scripts/extensions/third-party/Neconyan-Hopper/src/ui.js': ['el', 'icon', 'hostTag', 'translate', 'button', 'profileView', 'whoToFollow'],
    }, 'ko-kr');

    const result = await page.evaluate(() => {
        const { scope, t, translate, applyLocale } = window.renderHarness;
        globalThis.SillyTavern = { getContext: () => ({ t, translate }) };
        const me = { key: 'persona:me', kind: 'persona', name: 'Me', handle: 'me' };
        const charAcc = { key: 'char:c1', kind: 'character', name: 'Nori', handle: 'nori' };
        Object.assign(scope, {
            KIND_CHARACTER: 'character',
            mutationTask: null,
            followingKeys: () => new Set(),
            personaAccount: () => me,
            accountFor: key => (key === charAcc.key ? charAcc : key === me.key ? me : null),
            avatarNode: () => document.createElement('div'),
            avatarButton: () => document.createElement('div'),
            plural: (n, word) => `${n} ${word}`,
            section: () => document.createElement('section'),
            state: {
                profileKey: charAcc.key,
                accounts: [me, charAcc],
                session: { follows: {}, posts: [], interactions: [] },
                feed: { posts: [], interactions: [] },
                busy: false,
            },
        });
        const root = document.getElementById('root');
        root.append(scope.profileView(), scope.whoToFollow());
        applyLocale(root);
        const buttons = [...root.querySelectorAll('[data-focus-key="follow:char:c1"]')];
        return buttons.map(btn => ({ text: btn.textContent.trim(), title: btn.title }));
    });

    expect(result).toEqual([
        { text: '팔로우', title: '팔로우' },
        { text: '팔로우', title: '팔로우' },
    ]);
});

test('Scratchpad Change button uses verb scoped.action.change in tr-tr', async ({ page }) => {
    await openSlicedRenderer(page, {
        '../public/scripts/notebooks/dom.js': ['h', 'append', 'clear'],
        '../public/scripts/scratchpad/index.js': ['renderChat'],
    }, 'tr-tr');

    const buttonText = await page.evaluate(() => {
        const { scope, applyLocale } = window.renderHarness;
        const summary = document.createElement('div');
        const pinnedNote = document.createElement('button');
        pinnedNote.append(document.createElement('span'));
        Object.assign(scope, {
            app: { source: { kind: 'chat', key: 'c1' }, assistant: 'miso', el: { summary, pinnedNote } },
            activeSession: () => null,
            currentSettings: () => ({}),
            assistantInfo: () => ({ id: 'miso', name: 'Miso' }),
            sessionAssistants: () => ['miso'],
            randomReplyEnabled: () => false,
            contextSummary: () => 'Reading 10 messages',
            historyCount: () => 0,
            iconButton: (label, _onClick, { className = '' } = {}) => scope.h('button', { class: className, text: label }),
            renderOverview: () => undefined,
            renderMessages: () => undefined,
            renderComposer: () => undefined,
        });
        document.getElementById('root').append(summary);
        scope.renderChat();
        applyLocale(summary);
        return summary.querySelector('.scratchpad-link').textContent.trim();
    });

    expect(buttonText).toBe('Değiştir');
});

test('hotkeys, Help, checkpoint and contrastive controls keep their scoped and whole translations', async ({ page }) => {
    const [hotkeysHtml, helpHtml, indexHtml] = await Promise.all([
        readFile(new URL('../public/scripts/templates/hotkeys.html', import.meta.url), 'utf8'),
        readFile(new URL('../public/scripts/templates/help.html', import.meta.url), 'utf8'),
        readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    ]);
    const contrastiveMatch = indexHtml.match(/<div[^>]*data-i18n="\[title\]Contrastive_search_txt"[^>]*>/);
    const checkpointMatch = indexHtml.match(/<div[^>]*data-tooltip="Open checkpoint chat[^>]*>/);
    expect(contrastiveMatch).toBeTruthy();
    expect(checkpointMatch).toBeTruthy();

    await openSlicedRenderer(page, {}, 'is-is');
    const isResult = await page.evaluate(html => {
        const root = document.getElementById('root');
        root.innerHTML = html;
        window.renderHarness.applyLocale(root);
        return {
            key7: root.querySelector('[data-i18n="help_hotkeys_7"]').textContent.trim(),
            enter: root.querySelector('[data-i18n="scoped.key.enter"]').textContent.trim(),
            key19_1: root.querySelector('[data-i18n="help_hotkeys_19_1"]').textContent.trim(),
            key20: root.querySelector('[data-i18n="help_hotkeys_20"]').textContent.trim(),
        };
    }, hotkeysHtml);
    expect(isResult).toEqual({
        key7: 'Hægri',
        enter: 'Enter',
        key19_1: 'Skruna neðst í spjallið',
        key20: 'Markdown-flýtilyklar',
    });

    await openSlicedRenderer(page, {}, 'fr-fr');
    const frKbd = await page.evaluate(html => {
        const root = document.getElementById('root');
        root.innerHTML = html;
        window.renderHarness.applyLocale(root);
        return [...root.querySelectorAll('.necoHelpList--keys kbd[data-i18n="scoped.key.enter"]')].map(node => node.textContent.trim());
    }, helpHtml);
    expect(frKbd).toEqual(['Entrée', 'Entrée', 'Entrée']);

    const ukDictionary = await openSlicedRenderer(page, {}, 'uk-ua');
    const ukHotkey = await page.evaluate(html => {
        const root = document.getElementById('root');
        root.innerHTML = html;
        window.renderHarness.applyLocale(root);
        return ['scoped.key.enter', 'help_hotkeys_10_1'].map(key => root.querySelector(`[data-i18n="${key}"]`).textContent.trim());
    }, hotkeysHtml);
    expect(ukDictionary.Enter).toBe('Увійти');
    expect(ukHotkey).toEqual(['Enter', ukDictionary.help_hotkeys_10_1]);

    const deDictionary = await openSlicedRenderer(page, {}, 'de-de');
    const deTitle = await page.evaluate(([contrastive, checkpoint]) => {
        const root = document.getElementById('root');
        root.innerHTML = `${contrastive}</div>${checkpoint}</div>`;
        window.renderHarness.applyLocale(root);
        const bookmark = root.querySelector('.mes_bookmark');
        return {
            contrastive: root.querySelector('[data-i18n="[title]Contrastive_search_txt"]').getAttribute('title'),
            checkpoint: bookmark.getAttribute('data-tooltip'),
            ariaLabel: bookmark.getAttribute('aria-label'),
        };
    }, [contrastiveMatch[0], checkpointMatch[0]]);
    expect(deTitle.contrastive).toContain('Ein Sampler, der Vielfalt fördert');
    expect(deTitle.checkpoint).toBe(deDictionary['Open checkpoint chat\nShift+Click to replace the existing checkpoint with a new one']);
    expect(deTitle.ariaLabel).toBe(deDictionary['Open checkpoint chat']);
});

test('broad 1-word fallback keeps untranslated static captions in English while translating dynamic and anchored captions', async ({ page }) => {
    const source = await readFile(new URL('../public/scripts/ui-localization.js', import.meta.url), 'utf8');
    const readJson = async file => JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
    const enAliases = await readJson('../public/locales/neconyan/en-aliases.json');
    const loadDictionary = async language => assembleLocaleData({
        base: await readJson(`../public/locales/${language}.json`),
        supplement: await readJson(`../public/locales/neconyan/${language}.json`),
        catalogue: enAliases,
    }).dictionary;

    const [viDictionary, deDictionary] = await Promise.all([loadDictionary('vi-vn'), loadDictionary('de-de')]);
    const staticCaptions = [
        'Import a character',
        'Use chat retrieval in replies',
        'Open a chat to use Story Mode',
        'Settings recovery failed.',
        'No TTS provider is selected.',
        'Save tagged copy',
    ];
    // Simulate a newly added/untranslated static caption by stripping any exact entry while keeping all shipped ${0} patterns.
    const withoutExact = (dictionary, keys) => Object.fromEntries(Object.entries(dictionary).filter(([key]) => !keys.includes(key)));
    const viUntranslated = withoutExact(viDictionary, staticCaptions);
    const deUntranslated = {
        ...withoutExact(deDictionary, staticCaptions),
        // Ensure broad 1-word patterns exist in the inline+shipped dictionary for every static probe.
        'Import ${0}': deDictionary['Import ${0}'] || 'Importieren ${0}',
        'Use ${0}': deDictionary['Use ${0}'] || '${0} verwenden',
        'Open ${0}': deDictionary['Open ${0}'] || '${0} öffnen',
        'Settings ${0}': deDictionary['Settings ${0}'] || 'Einstellungen ${0}',
        '${0} selected.': deDictionary['${0} selected.'] || '${0} ausgewählt.',
        '${0} copy': deDictionary['${0} copy'] || '${0} Kopie',
    };
    const dynamicCaptions = [
        ['Open Characters', 'Charaktere öffnen'],
        ['Open Lorebooks', 'Lorebooks öffnen'],
        ['Open Quick Image Gen', 'Quick Image Gen öffnen'],
        ['History (3)', 'Verlauf (3)'],
        ['Books: 4', 'Bücher: 4'],
        ['Turn 3', 'Zug 3'],
        ['Use Claude', 'Claude verwenden'],
        ['Edit Élodie', 'Élodie bearbeiten'],
        ['Distilled - My Book', 'Destilliert – My Book'],
        ['Scroll Settings sections left', 'Bereiche in „Einstellungen“ nach links scrollen'],
    ];

    await page.setContent(`
        <main>
            <section id="vi-root">
                ${staticCaptions.map((caption, i) => `<button id="vi-static-${i}" type="button" title="${caption}" aria-label="${caption}">${caption}</button>`).join('')}
            </section>
            <section id="de-root">
                ${staticCaptions.map((caption, i) => `<button id="de-static-${i}" type="button" title="${caption}" aria-label="${caption}">${caption}</button>`).join('')}
                ${dynamicCaptions.map(([caption], i) => `<button id="de-dynamic-${i}" type="button" title="${caption}" aria-label="${caption}">${caption}</button>`).join('')}
            </section>
        </main>`);
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.localizeControls = localizeControls;` });
    await page.waitForFunction(() => typeof window.localizeControls === 'function');

    const viResult = await page.evaluate(([dictionary, count]) => {
        window.localizeControls(document.getElementById('vi-root'), dictionary);
        return Array.from({ length: count }, (_, i) => {
            const el = document.getElementById(`vi-static-${i}`);
            return [el.textContent, el.getAttribute('title'), el.getAttribute('aria-label')];
        });
    }, [viUntranslated, staticCaptions.length]);
    expect(viResult).toEqual(staticCaptions.map(caption => [caption, caption, caption]));

    const deResult = await page.evaluate(([dictionary, staticCount, dynamicCount]) => {
        window.localizeControls(document.getElementById('de-root'), dictionary);
        const readRow = prefix => index => {
            const el = document.getElementById(`${prefix}-${index}`);
            return [el.textContent, el.getAttribute('title'), el.getAttribute('aria-label')];
        };
        return {
            staticRows: Array.from({ length: staticCount }, (_, i) => readRow('de-static')(i)),
            dynamicRows: Array.from({ length: dynamicCount }, (_, i) => readRow('de-dynamic')(i)),
        };
    }, [deUntranslated, staticCaptions.length, dynamicCaptions.length]);

    expect(deResult.staticRows).toEqual(staticCaptions.map(caption => [caption, caption, caption]));
    expect(deResult.dynamicRows).toEqual(dynamicCaptions.map(([, expected]) => [expected, expected, expected]));
});
