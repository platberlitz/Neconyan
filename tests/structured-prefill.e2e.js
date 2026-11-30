/* global document, window, getComputedStyle */
/* eslint-disable playwright/no-conditional-in-test -- Exercise the same contract across reply locations and viewports. */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, test } from './neconyan-conversation-durable-fixture.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { compileStructuredPrefill, STRUCTURED_PREFILL_PRESETS } from '../public/scripts/structured-prefill.js';
import { decodePrefillStream } from '../src/structured-prefill.js';

test.setTimeout(180000);
const screenshots = process.env.NECONYAN_PREFILL_SCREENSHOTS;
const captionScreenshots = process.env.NECONYAN_M140_SCREENSHOTS;
const prefix = 'Private starter. ';
const prose = 'Nova opens the window. The rain has stopped.';

async function openControls(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'advanced-formatting'));
    const later = page.getByRole('button', { name: 'Not now', exact: true });
    if (await later.isVisible()) await later.click();
    const header = page.locator('#sb-af-prefill > .inline-drawer-header');
    if (await header.getAttribute('aria-expanded') !== 'true') await header.click();
    await expect(page.locator('#structured-prefill-settings')).toBeVisible();
}

async function capture(page, filename, directory = screenshots) {
    const dismiss = page.locator('#neconyan-crash-notice [data-crash-action="dismiss"]');
    if (await dismiss.isVisible()) await dismiss.click();
    await settleCssTransitions(page);
    await page.screenshot({ path: path.join(directory, filename) });
}

const statusIntroduction = 'This line shows whether agents are running, how many you have, how many are switched on, and how many **prompt tokens** the switched-on agents add to each request. Tokens are the pieces of text models count.';
const statusInstructions = 'Turn off **Agents On** to pause future runs. Each agent keeps its own switch. To cancel a run in progress, use **Stop agent**, which appears only while an agent is running.';
const oldStatusInstructions = '**Agents On** pauses every agent at once and keeps each agent\'s own switch as it was. **Stop agent** appears only while an agent is running.';
const localizedStatusInstructions = 'Künftige Läufe pausierst du über **Agenten an**. Jeder Agent behält seinen Schalter. Einen laufenden Agenten hältst du mit **Agent stoppen** an. Die Schaltfläche erscheint während eines Laufs.';

async function openCaptionFixture(app, phone = false) {
    return app.account({ phone, configureSettings: saved => {
        saved.accountStorage['neconyanToolTourInvite.formatting'] = 'seen';
        saved.accountStorage['neconyanToolTourInvite.agents'] = 'seen';
    } });
}

async function checkTemplateLegend(page, expected) {
    await openControls(page);
    const details = page.locator('#structured-prefill-settings > div > details').first();
    if (!await details.evaluate(node => node.open)) await details.locator('summary').click();
    const legend = details.locator('p[data-i18n-ignore]');
    await expect(legend).toBeVisible();
    await expect(legend.locator('[data-i18n="scoped.template_legend.participant_name"]')).toHaveText(expected);
    await expect(legend.locator('code')).toHaveText([
        '[[w:2-5]]', '[[opt:yes|no]]', '[[re:[A-Z]+]]', '[[free]]', '[[name]]', '[[emotion]]', '[[action]]',
        '[[thought]]', '[[line:2]]', '[[num:1-10]]',
    ]);
    await expect(legend).toContainText(`[[name]] ${expected}, [[emotion]]`);
    await legend.scrollIntoViewIfNeeded();
}

async function checkAgentsStatusTour(page, introduction, instructions, screenshot) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
    await expect(page.locator('#ica--settings')).toBeVisible();
    await page.locator('.neconyan-native-page-heading[data-tool-page="agents"] .neconyan-tool-tour-button').click();
    const tour = page.locator('#neconyan-tool-tour');
    await expect(tour).toHaveAttribute('data-step', 'welcome');
    await tour.locator('[data-tool-tour-next]').click();
    await expect(tour).toHaveAttribute('data-step', 'overview');
    const paragraphs = tour.locator('.neconyan-tool-tour-body p');
    await expect(paragraphs).toHaveText([introduction, instructions].map(line => line.replaceAll('**', '')));
    await expect(paragraphs.nth(1).locator('strong')).toHaveText(instructions.split('**').filter((_, index) => index % 2 === 1));
    if (captionScreenshots && screenshot) await capture(page, screenshot, captionScreenshots);
    await tour.locator('.neconyan-tool-tour-close').click();
}

for (const phone of [true, false]) {
    test(`M140 participant legend and Agents status tour in English on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const account = await openCaptionFixture(app, phone);
        const page = await account.open({ workspace: false });
        const viewport = phone ? 'phone' : 'desktop';
        await checkTemplateLegend(page, 'participant name');
        if (captionScreenshots) await capture(page, `prefill-legend-en-${viewport}.png`, captionScreenshots);
        await checkAgentsStatusTour(page, statusIntroduction, statusInstructions, `agents-status-tour-en-${viewport}.png`);
        await page.close();
    });
}

test('M140 participant legend and Agents status tour use the new keys with translated captions and English fallback', async ({ app }) => {
    const account = await openCaptionFixture(app);
    await account.context.addInitScript(() => window.localStorage.setItem('language', 'de-de'));
    const localizedCaptions = {
        [statusInstructions]: localizedStatusInstructions,
        'scoped.template_legend.participant_name': 'Name eines Teilnehmers',
    };
    await account.context.route(/\/locales\/(?:neconyan\/)?de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        const dictionary = { ...await response.json() };
        for (const key of Object.keys(localizedCaptions)) delete dictionary[key];
        if (new URL(route.request().url()).pathname.endsWith('/neconyan/de-de.json')) {
            Object.assign(dictionary, {
                [oldStatusInstructions]: 'Veralteter Abschnitt über Agenten.',
                'scoped.template_legend.chat_name': 'Veralteter Chatname',
                'chat name,': 'Veralteter Chatname,',
                'participant name': 'Falsche gewöhnliche Übersetzung',
                '[[name]]': 'Falscher Platzhalter',
            });
        }
        await route.fulfill({ response, json: dictionary });
    });
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    const dictionary = JSON.parse(await readFile(new URL('../public/locales/neconyan/de-de.json', import.meta.url), 'utf8'));
    await checkTemplateLegend(page, 'participant name');
    await checkAgentsStatusTour(page, dictionary[statusIntroduction], statusInstructions);

    await page.evaluate(async overlay => {
        const { addLocaleData, applyLocale } = await import('/scripts/i18n.js');
        addLocaleData('de-de', overlay);
        applyLocale(document);
    }, localizedCaptions);
    await checkTemplateLegend(page, 'Name eines Teilnehmers');
    await checkAgentsStatusTour(page, dictionary[statusIntroduction], localizedStatusInstructions);
    await page.close();
});

test('L10N-36: bundled descriptions and reply checks localise without rewriting starter data', async ({ app }) => {
    const account = await app.account({ activeConnection: true });
    await account.context.addInitScript(() => window.localStorage.setItem('language', 'de-de'));
    await account.context.route('**/locales/neconyan/de-de.json', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(),
            'The starter model failed.': 'Fixture: Starter fehlgeschlagen.',
            'The main reply continued with an empty [[pg]] slot.': 'Fixture: Weiter mit leerem [[pg]].',
            'Save a model in this connection profile.': 'Fixture: Modell im Profil speichern.',
            Notes: 'Fixture: Notes must stay raw inside warnings.',
        } });
    });
    const page = await account.open({ workspace: false });
    const dictionary = JSON.parse(await readFile(new URL('../public/locales/neconyan/de-de.json', import.meta.url), 'utf8'));
    await openControls(page);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    const details = page.locator('#structured-prefill-settings');
    await expect(details).toHaveJSProperty('open', true);
    const description = details.locator('[data-sp-description]');
    const bundled = details.locator('[data-sp-bundled]');
    const starter = details.locator('[data-sp="override_prefill_text"]');
    await expect(bundled).toBeVisible();
    const defaultDescription = dictionary['Choose a preset, check its starter template, then turn on Structured Prefill. Your saved presets stay separate.'];
    await expect(description).toHaveText(defaultDescription);
    await expect(starter).toHaveAttribute('placeholder', dictionary['I feel [[opt:calm|curious]]. [[keep]]']);
    for (const preset of STRUCTURED_PREFILL_PRESETS) {
        await bundled.selectOption(preset.name);
        await expect(bundled).toHaveValue(preset.name);
        await expect(bundled.locator('option:checked')).toHaveText(dictionary[preset.name] ?? preset.name);
        await expect(description).toHaveText(dictionary[preset.description]);
        await expect(starter).toHaveValue(preset.override_prefill_text);
        await description.evaluate(async () => (await import('/scripts/i18n.js')).applyLocale(document));
        await expect(description).toHaveText(dictionary[preset.description]);
    }
    await bundled.selectOption('');
    await expect(description).toHaveText(defaultDescription);
    await expect(starter).toHaveValue('[[pg]]');
    await starter.fill('[[opt:Default|Curious]]: {{char}} [[keep]]');
    await expect(starter).toHaveValue('[[opt:Default|Curious]]: {{char}} [[keep]]');
    await expect(description).toHaveText(defaultDescription);
    const status = details.locator('[data-sp-verification]');
    await status.evaluate(async () => {
        const { reportStructuredPrefillStatus } = await import('/scripts/structured-prefill.js');
        reportStructuredPrefillStatus({ verification: 'matched', method: 'instructions', source: 'custom',
            model: 'Default ${0}', starter: 'generated', warnings: ['Notes'] });
    });
    await expect(status).toHaveText([
        dictionary['Provider accepted the request. Reply matches the full pattern.'],
        dictionary['Instructions are best effort.'],
        'custom · Default ${0}',
        dictionary['Starter model supplied the opening.'],
        'Notes',
    ].join(' '));
    for (const [detail, expected] of [
        ['', 'Fixture: Starter fehlgeschlagen. Fixture: Weiter mit leerem [[pg]].'],
        ['Save a model in this connection profile.', 'Fixture: Starter fehlgeschlagen. Fixture: Modell im Profil speichern. Fixture: Weiter mit leerem [[pg]].'],
        ['Notes', 'Fixture: Starter fehlgeschlagen. Notes Fixture: Weiter mit leerem [[pg]].'],
    ]) {
        await status.evaluate(async (_element, detail) => {
            const { reportStructuredPrefillStatus, structuredPrefillStarterWarning } = await import('/scripts/structured-prefill.js');
            reportStructuredPrefillStatus({
                verification: 'matched', source: 'custom', model: 'Default ${0}', starter: 'failed',
                warnings: [structuredPrefillStarterWarning(detail), 'Notes'],
            });
        }, detail);
        await expect(status).toHaveText([
            dictionary['Provider accepted the request. Reply matches the full pattern.'], 'custom · Default ${0}', expected, 'Notes',
        ].join(' '));
    }
});

for (const [location, phone] of [['browser', false], ['server', true]]) {
    test(`${location} Starter sends a separate request with expanded chat stops`, async ({ app }) => {
        const calls = [];
        const account = await app.account({ phone, activeConnection: true, configureSettings: saved => {
            saved.power_user.reply_generation_location = location;
            saved.power_user.custom_stopping_strings_macro = true;
            saved.power_user.custom_stopping_strings = '["{{char}}:STOP"]';
            saved.power_user.structured_prefill = { enabled: true, min_chars_after_prefix: 0, hide_prefill_in_display: false,
                override_prefill_enabled: true, override_prefill_text: '[[pg]] ', prefill_gen_enabled: true,
                prefill_gen_profile_id: 'starter', prefill_gen_stop: '{{char}}:END', prefill_gen_max_tokens: 15 };
            saved.extension_settings.connectionManager.profiles.push({ ...saved.extension_settings.connectionManager.profiles[0], id: 'starter', name: 'Starter fixture', model: 'starter-model' });
        } });
        app.provider.mode.reply = body => {
            calls.push(body);
            return { choices: [{ message: { content: body.model === 'starter-model' ? 'Nova smiles.' : JSON.stringify({ response: 'Nova smiles. ' + prose }) }, finish_reason: 'stop' }] };
        };
        const page = await account.open({ workspace: false });
        await page.evaluate(async avatar => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }, account.avatar);
        await acknowledgeActiveSettings(page);
        await page.locator('#send_textarea').fill('Open the window.');
        await page.locator('#send_but').click();
        await expect(page.locator('#chat .mes').last().locator('.mes_text')).toContainText('Nova smiles. ' + prose, { timeout: 60000 });
        expect(calls).toHaveLength(2);
        expect(calls[0].model).toBe('starter-model');
        expect(calls[0].max_tokens).toBe(15);
        expect(calls[0].stop).toEqual(['Durable Nova:STOP', 'Durable Nova:END']);
        expect(calls[0].response_format).toBeUndefined();
        expect(new RegExp(calls[1].response_format.json_schema.schema.properties.response.pattern).test('Nova smiles. ' + prose)).toBe(true);
        await openControls(page);
        await expect(page.locator('[data-sp-verification]')).toContainText('Starter model supplied the opening.');
        await page.locator('[data-sp-verification]').scrollIntoViewIfNeeded();
        if (screenshots) await capture(page, `starter-${phone ? 'phone' : 'desktop'}-success.png`);
        await page.close();
    });
}

for (const phone of [false, true]) {
    test(`Starter explains a missing saved model on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        let calls = 0;
        const account = await app.account({ phone, activeConnection: true, configureSettings: saved => {
            saved.power_user.structured_prefill = { enabled: true, min_chars_after_prefix: 0,
                override_prefill_enabled: true, override_prefill_text: '[[pg]]', prefill_gen_enabled: true, prefill_gen_profile_id: 'starter' };
            saved.extension_settings.connectionManager.profiles.push({ id: 'starter', name: 'Starter fixture', mode: 'cc', api: 'nanogpt', model: null });
        } });
        app.provider.mode.reply = () => {
            calls++;
            return { choices: [{ message: { content: JSON.stringify({ response: prose }) }, finish_reason: 'stop' }] };
        };
        const page = await account.open({ workspace: false });
        await page.evaluate(async avatar => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }, account.avatar);
        await acknowledgeActiveSettings(page);
        await page.locator('#send_textarea').fill('Open the window.');
        await page.locator('#send_but').click();
        await expect(page.locator('#chat .mes').last().locator('.mes_text')).toHaveText(prose, { timeout: 60000 });
        expect(calls).toBe(1);
        await openControls(page);
        const status = page.locator('[data-sp-verification]');
        await expect(status).toContainText('Save a model in this connection profile.');
        const bounds = await status.evaluate(element => ({ overflow: element.scrollWidth - element.clientWidth, fontSize: getComputedStyle(element).fontSize }));
        expect(bounds.overflow).toBeLessThanOrEqual(2);
        expect(parseFloat(bounds.fontSize)).toBeGreaterThanOrEqual(12);
        if (screenshots) {
            await status.scrollIntoViewIfNeeded();
            await capture(page, `starter-${phone ? 'phone' : 'desktop'}-after.png`);
            // Reconstruct the old warning from the same recorded reply for the copy comparison.
            await page.evaluate(async () => {
                const { reportStructuredPrefillStatus } = await import('/scripts/structured-prefill.js');
                const metadata = (await import('/script.js')).chat.at(-1).extra.structured_prefill;
                reportStructuredPrefillStatus({ ...metadata, warnings: ['The starter model failed. The main reply continued with an empty [[pg]] slot.'] });
            });
            await capture(page, `starter-${phone ? 'phone' : 'desktop'}-before.png`);
        }
        await page.close();
    });
}

for (const [location, stream, phone] of [['browser', false, false], ['browser', true, true], ['server', false, true]]) {
    test(`${location} ${stream ? 'streamed' : 'buffered'} prefill keeps full history and hides only its saved prefix`, async ({ app }, info) => {
        let sent;
        const account = await app.account({ phone, activeConnection: true, configureSettings: saved => {
            saved.power_user.reply_generation_location = location;
            saved.power_user.user_prompt_bias = prefix;
            saved.power_user.structured_prefill = { enabled: true, min_chars_after_prefix: 0 };
            saved.oai_settings.stream_openai = stream;
        } });
        account.context.on('page', page => page.on('pageerror', error => info.attach('page-error', { body: error.stack, contentType: 'text/plain' })));
        const encoded = JSON.stringify({ response: prefix + prose });
        app.provider.mode.reply = body => {
            sent = body;
            return { choices: [{ message: { content: encoded }, finish_reason: 'stop' }] };
        };
        if (stream) app.provider.mode.streamReply = body => {
            sent = body;
            return { first: encoded.slice(0, -2), rest: '"}' };
        };
        const page = await account.open({ workspace: false });
        page.setDefaultTimeout(15000);
        if (screenshots && location === 'browser') {
            const beforeHtml = execFileSync('git', ['show', 'origin/staging:public/index.html'], { encoding: 'utf8' });
            await page.route(app.url + '/', route => route.fulfill({ contentType: 'text/html', body: beforeHtml }));
            await page.reload();
            await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
            await openControls(page);
            await page.locator('#sb-af-prefill').scrollIntoViewIfNeeded();
            await capture(page, `prefill-${phone ? 'phone' : 'desktop'}-before.png`);
            await page.unroute(app.url + '/');
            await page.reload();
            await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
        }
        await openControls(page);
        const controls = page.locator('#structured-prefill-settings');
        await expect(controls.locator('[data-sp="enabled"]')).toBeChecked();
        await controls.locator('[data-sp="output_method"]').selectOption('instructions');
        await expect(controls.locator('[data-sp="output_method"]')).toHaveValue('instructions');
        await controls.locator('[data-sp="output_method"]').selectOption('schema');
        await controls.locator('[data-sp="override_prefill_enabled"]').check();
        await controls.locator('[data-sp="override_prefill_text"]').fill(prefix + '[[keep]]');
        if (screenshots && location === 'browser') {
            await page.locator('#sb-af-prefill').evaluate(element => element.scrollIntoView({ block: 'start' }));
            await capture(page, `prefill-${phone ? 'phone' : 'desktop'}-after.png`);
        }
        const bounds = await page.locator('#sb-af-prefill').evaluate(card => {
            const outer = card.getBoundingClientRect();
            const text = card.querySelector('#structured-prefill-settings > div > p.description').getBoundingClientRect();
            return { width: outer.width, overflow: card.scrollWidth - card.clientWidth, leftInset: text.left - outer.left, rightInset: outer.right - text.right };
        });
        expect(bounds.width).toBeGreaterThan(200);
        expect(bounds.overflow).toBeLessThanOrEqual(2);
        expect(bounds.leftInset).toBeGreaterThanOrEqual(12);
        expect(bounds.rightInset).toBeGreaterThanOrEqual(12);
        await controls.getByText('Prefill presets', { exact: true }).click();
        for (const accent of [null, 'Pearl', 'Midnight Ink']) {
            if (accent) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${accent} accent profile"]`).evaluate(element => element.click());
            await settleCssTransitions(page);
            const measurement = await controls.locator('[data-sp-action="save"]').evaluate(async element => {
                const { contrastRatio } = await import('/scripts/theme-contrast.js');
                const canvas = document.createElement('canvas').getContext('2d');
                const rgb = colour => {
                    canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1);
                    return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
                };
                const style = getComputedStyle(element);
                return { contrast: contrastRatio(rgb(style.color), rgb(style.backgroundColor)), height: element.getBoundingClientRect().height };
            });
            expect(measurement.contrast, String(accent)).toBeGreaterThanOrEqual(4.5);
            expect(measurement.height).toBeGreaterThanOrEqual(phone ? 44 : 32);
        }
        await controls.locator('[data-sp-name]').fill('My starter');
        await controls.locator('[data-sp-action="save"]').click();
        await expect(controls.locator('[data-sp-bundled] option')).toHaveCount(6);
        await controls.locator('[data-sp="enabled"]').uncheck();
        await controls.locator('[data-sp-bundled]').selectOption({ label: 'Action first' });
        await expect(controls.locator('[data-sp="enabled"]')).not.toBeChecked();
        await expect(controls.locator('[data-sp="override_prefill_text"]')).toHaveValue('*[[action]]*');
        await expect(controls.locator('[data-sp-presets] option[value="My starter"]')).toHaveCount(1);
        await controls.locator('[data-sp="enabled"]').check();
        await controls.locator('[data-sp="override_prefill_text"]').fill('Changed');
        await controls.locator('[data-sp-presets]').selectOption('');
        await controls.locator('[data-sp-presets]').selectOption('My starter');
        await expect(controls.locator('[data-sp="override_prefill_text"]')).toHaveValue(prefix + '[[keep]]');
        const commandResult = await page.evaluate(async () => {
            const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
            const selected = await executeSlashCommandsWithOptions('/sp-preset My starter');
            const listed = await executeSlashCommandsWithOptions('/sp-preset-list');
            return { selected: selected.pipe, listed: JSON.parse(listed.pipe) };
        });
        expect(commandResult).toEqual({ selected: 'My starter', listed: ['My starter'] });
        await controls.locator('[data-sp-import]').setInputFiles({ name: 'upstream.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ name: 'Imported', min_chars_after_prefix: 12 })) });
        await expect(controls.locator('[data-sp-presets] option[value="Imported"]')).toHaveCount(1);
        await page.evaluate(async avatar => {
            window.NeconyanShell.closeWorkspace();
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }, account.avatar);
        await acknowledgeActiveSettings(page);
        await page.locator('#send_textarea').fill('Open the window.');
        await page.locator('#send_but').click();
        if (stream) {
            await expect.poll(() => Boolean(app.provider.mode.finishStream)).toBe(true);
            // Text appears before the JSON envelope closes.
            await expect(page.locator('#chat .mes').last().locator('.mes_text')).toContainText(prose);
            app.provider.mode.finishStream();
        }
        await expect(page.locator('#chat .mes').last().locator('.mes_text')).toHaveText(prose, { timeout: 60000 });
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).chat.at(-1)?.mes)).toBe(prefix + prose);
        expect(sent.response_format.json_schema.schema.properties.response.pattern).toContain('Private starter');
        expect(sent.messages.some(item => item.role === 'assistant' && item.content === prefix)).toBe(false);
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).chat.at(-1)?.extra?.structured_prefill?.hidden_prefix)).toBe(prefix);
        await expect(controls.locator('[data-sp-verification]')).toHaveAttribute('data-verification', 'matched');
        await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            power_user.structured_prefill.enabled = false;
            power_user.structured_prefill.hide_prefill_in_display = false;
            await (await import('/script.js')).saveSettings(0);
        });
        await page.reload();
        await expect(page.locator('body')).toHaveClass(/neconyan-rail-ready/, { timeout: 60000 });
        await page.evaluate(async avatar => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }, account.avatar);
        await expect(page.locator('#chat .mes').last().locator('.mes_text')).toHaveText(prose, { timeout: 30000 });
        await expect(page.locator('[data-sp-verification]')).toHaveAttribute('data-verification', 'matched');
        await page.close();
    });
}

test('the browser reads native Claude, Gemini, Cohere and Responses streams with reasoning intact', async ({ app }) => {
    const account = await app.account();
    const page = await account.open({ workspace: false });
    const encoded = JSON.stringify({ response: prefix + prose });
    const replies = {
        claude: [{ type: 'content_block_delta', delta: { thinking: 'Thinking' } }, { type: 'content_block_delta', delta: { text: encoded } },
            { type: 'message_delta', delta: { stop_reason: 'end_turn' } }],
        makersuite: [{ candidates: [{ content: { parts: [{ thought: true, text: 'Thinking' }, { text: encoded }] }, finishReason: 'STOP' }] }],
        cohere: [{ type: 'content-delta', delta: { message: { tool_plan: 'Thinking' } } }, { type: 'content-delta', delta: { message: { content: { text: encoded } } } },
            { type: 'message-end', delta: { finish_reason: 'COMPLETE' } }],
        openai_responses: [{ type: 'response.reasoning_summary_text.delta', delta: 'Thinking' }, { type: 'response.output_text.delta', delta: encoded },
            { type: 'response.completed', response: { status: 'completed' } }],
    };
    for (const [source, events] of Object.entries(replies)) {
        let sse = '';
        const upstream = Readable.from(events.map(event => `data: ${JSON.stringify(event)}\n\n`));
        for await (const chunk of decodePrefillStream(upstream, compileStructuredPrefill(prefix, { min_chars_after_prefix: 0 }))) sse += chunk;
        const result = await page.evaluate(async ({ source, sse }) => {
            const { readChatCompletionStream } = await import('/scripts/openai.js');
            let last;
            for await (const frame of readChatCompletionStream(new window.Response(sse), { chatCompletionSource: source, overrideShowThoughts: true })()) last = frame;
            return { text: last.text, reasoning: last.state.reasoning, metadata: last.state.structuredPrefill, outcome: last.state.outcome };
        }, { source, sse });
        expect(result.text, source).toBe(prefix + prose);
        expect(result.reasoning, source).toBe('Thinking');
        expect(result.metadata.hidden_prefix, source).toBe(prefix);
        expect(result.metadata.verification, source).toBe('matched');
        expect(result.outcome, source).toBeNull();
    }
    const continued = await page.evaluate(async ({ avatar, prefix, prose }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        const message = core.chat.at(-1);
        message.mes = prefix + prose;
        message.extra ??= {};
        message.extra.structured_prefill = { applied: true, hidden_prefix: prefix, verification: 'matched' };
        await core.saveReply({ type: 'continue', getMessage: ' More.', structuredPrefill: {
            applied: true, accepted: true, verification: 'mismatch', hidden_prefix: '', continuation: true,
        } });
        return { text: message.mes, metadata: message.extra.structured_prefill };
    }, { avatar: account.avatar, prefix, prose });
    expect(continued.text).toBe(prefix + prose + ' More.');
    expect(continued.metadata.hidden_prefix).toBe(prefix);
    expect(continued.metadata.verification).toBe('mismatch');
    await expect(page.locator('[data-sp-verification]')).toHaveAttribute('data-verification', 'mismatch');
    await page.close();
});

for (const phone of [false, true]) {
    test(`Formatting tour follows prefill controls on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const account = await app.account({ phone });
        const page = await account.open({ workspace: false });
        await openControls(page);
        await page.locator('#left-nav-panel .sb-shell-header .neconyan-tool-tour-button').click();
        const tour = page.locator('#neconyan-tool-tour');
        await expect(tour).toBeVisible();
        await page.locator('[data-sp-bundled]').click();
        await page.keyboard.press('Tab');
        await expect(tour).toHaveAttribute('data-step', 'prefill-presets');
        for (const step of ['prefill-template', 'prefill-history', 'prefill-verification', 'prefill-generator']) {
            await tour.locator('[data-tool-tour-next]').click();
            await expect(tour).toHaveAttribute('data-step', step);
        }
        await expect(page.locator('[data-sp="enabled"]')).not.toBeChecked();
        if (screenshots) await capture(page, `prefill-${phone ? 'phone' : 'desktop'}-tour.png`);
        await page.close();
    });
}

test('a successful provider response that ignores the pattern reports a mismatch', async ({ app }) => {
    const account = await app.account({ activeConnection: true, configureSettings: saved => {
        saved.power_user.user_prompt_bias = prefix;
        saved.power_user.structured_prefill = { enabled: true, min_chars_after_prefix: 80 };
        saved.oai_settings.stream_openai = false;
    } });
    app.provider.mode.reply = { choices: [{ message: { content: JSON.stringify({ response: 'Different opening.' }) }, finish_reason: 'stop' }] };
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    await acknowledgeActiveSettings(page);
    await page.locator('#send_textarea').fill('Hello.');
    await page.locator('#send_but').click();
    await expect(page.locator('#chat .mes').last().locator('.mes_text')).toHaveText('Different opening.', { timeout: 60000 });
    await openControls(page);
    await expect(page.locator('[data-sp-verification]')).toHaveAttribute('data-verification', 'mismatch');
    await expect(page.locator('[data-sp-verification]')).toContainText('does not match');
    if (screenshots) await capture(page, 'prefill-desktop-mismatch.png');
    await page.route('**/api/backends/chat-completions/generate', route => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Schema unsupported' } }) }));
    const rejected = await page.evaluate(async () => {
        try {
            await (await import('/scripts/openai.js')).sendOpenAIRequest('normal', [{ role: 'assistant', content: 'Start ' }]);
            return false;
        } catch { return true; }
    });
    expect(rejected).toBe(true);
    await expect(page.locator('[data-sp-verification]')).toHaveAttribute('data-verification', 'failed');
    await expect(page.locator('[data-sp-verification]')).toContainText('not confirmed');
    await page.close();
});
