/* global document, localStorage, Node, window */
import { expect } from '@playwright/test';
import { searchAgentList } from './in-chat-agents-e2e-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';

async function openApp(app, locale, { translations = {}, phone = false, seedConversation = true, prepare = async () => {} } = {}) {
    const account = await app.account({ phone, seedConversation, contextOptions: { locale } });
    await account.context.addInitScript(language => localStorage.setItem('language', language), locale);
    if (Object.keys(translations).length) {
        await account.context.route(new RegExp('/locales/neconyan/' + locale + '\\.json(?:\\?|$)'), async route => {
            const response = await route.fetch();
            const shipped = await response.json();
            for (const key of Object.keys(translations)) {
                if (Object.hasOwn(shipped, key)) throw new Error('Locale fixture cannot replace a shipped key: ' + key);
            }
            await route.fulfill({ response, json: { ...shipped, ...translations } });
        });
    }
    await prepare(account.context);
    const page = await account.open({ workspace: false });
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await page.addLocatorHandler(page.locator('#qig-setup-wizard:visible'), async wizard => {
        await wizard.locator('.popup-button-cancel, .popup-button-ok').first().click();
    });
    await openCharacter(page, account.avatar);
    return page;
}

async function openAgents(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
    await expect(page.locator('#ica--settings')).toBeVisible();
    await expect.poll(() => page.evaluate(async () => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        return store.areAgentsLoaded() && store.getAgents().some(agent => agent.sourceTemplateId === 'tpl-dice-roller-companion');
    })).toBe(true);
}

async function openCharacter(page, avatar) {
    await page.evaluate(async avatar => {
        const app = await import('/script.js');
        await app.getCharacters();
        await app.selectCharacterById(app.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, avatar);
    await expect(page.locator('#chat .mes').first()).toContainText('Hello.');
}

async function openMewmory(page) {
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'mewmory'));
    await expect(page.locator('#mewmory-workspace')).toBeVisible();
    await expect(page.locator('#mewmory-tab-now')).toBeEnabled();
}

for (const device of ['desktop', 'phone']) {
    test.describe(`on ${device}`, () => {
        test('M114: Turkish Agents and Dice Roller keep reviewed captions', async ({ app }) => {
            const page = await openApp(app, 'tr-tr', { phone: device === 'phone', translations: { 'scoped.dice.more_dice': 'Test: add another die' } });
            await openAgents(page);
            const original = await page.evaluate(async () => {
                const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                const agent = store.getAgents().find(item => item.sourceTemplateId === 'tpl-dice-roller-companion');
                const { id, name, enabled, companion } = agent;
                await store.saveAgent(id, { update: draft => ({ ...draft, enabled: true, companion: { ...draft.companion, displayMode: 'panel' } }) });
                return { id, name, enabled, companion };
            });
            try {
                await searchAgentList(page, original.name, { agentId: original.id });
                const card = page.locator('.ica--agent-card[data-agent-id="' + original.id + '"]');
                await expect(page.locator('.ica--agent-tab-heading')).toHaveText('Türler');
                await expect(card.locator('[data-quick-depth] + span')).toHaveText('not');
                await page.evaluate(async () => {
                    const dashboard = await import('/scripts/extensions/in-chat-agents/companion/companion-dashboard.js');
                    void dashboard.openCompanionDashboard();
                });
                const dashboard = page.locator('dialog[open] .ica--cdash-row[data-agent-id="' + original.id + '"]');
                await expect(dashboard.locator('[data-action="window"] span')).toHaveText('Pencere');
                await page.locator('dialog[open] .popup-button-ok').click();
                await page.evaluate(async () => {
                    window.NeconyanShell.closeWorkspace();
                    Math.random = () => 0.85;
                    const panel = await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js');
                    panel.openCompanionPanel();
                });
                const widget = page.locator('#ica--tracker-panel .neco-dice');
                await expect(widget.locator('[data-name="difficulty"] [data-value="easy"]')).toHaveText('Kolay');
                await expect(widget.locator('[data-name="difficulty"] [data-value="hard"]')).toHaveText('Zor');
                await expect(widget.locator('[data-name="difficulty"] [data-value="extreme"]')).toHaveText('Ekstrem');
                await expect(widget.locator('[data-name="difficulty"] [data-value="custom"]')).toHaveText('Özel');
                await expect(widget.getByRole('button', { name: 'Test: add another die' })).toBeVisible();
                await widget.locator('.neco-dice-action').fill('Main ${0} <b>');
                await widget.locator('.neco-dice-roll').click();
                await expect(widget.locator('.neco-dice-outcome')).toHaveText('Başarı');
            } finally {
                await page.evaluate(async ({ id, enabled, companion }) => {
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    await store.saveAgent(id, { update: draft => ({ ...draft, enabled, companion }) });
                }, original);
            }
        });
    });
}

async function pushRecall(page, retrieval) {
    await page.evaluate(async retrieval => {
        const { mewmory, notifyMewmory, refreshMewmory } = await import('/scripts/mewmory/index.js');
        if (!mewmory.view) await refreshMewmory(undefined, { force: true });
        // Supply a diagnostics run through the actual Recall renderer.
        mewmory.view.recalls = [{
            status: 'local', at: Date.now(), selections: [], rejections: [], candidates: [], omitted: [],
            retrieval: { usedMode: 'lexical', documents: 0, indexed: 0, selected: [], limited: [], ...retrieval },
        }];
        notifyMewmory();
    }, retrieval);
}

test('M114: Mewmory Recall uses both complete diagnostics captions', async ({ app }) => {
    const page = await openApp(app, 'tr-tr', { translations: {
        'scoped.mewmory.recall_already_present': 'Test: ${0} passages already present.',
        'scoped.mewmory.recall_proposes_skipping': 'Test: proposed skips = ${0}.',
    } });
    await openMewmory(page);
    await page.locator('#mewmory-tab-recall').click();
    await pushRecall(page, { alreadyPresentSkipped: 3 });
    await expect(page.locator('#mewmory-pane-recall')).toContainText('Test: 3 passages already present.');
    await pushRecall(page, { proposedPassagesSkipped: 4 });
    await expect(page.locator('#mewmory-pane-recall')).toContainText('Test: proposed skips = 4.');
});

test('M114: Mewmory Thai settings search opens another model role', async ({ app }) => {
    const page = await openApp(app, 'th-th');
    await openMewmory(page);
    await page.locator('#mewmory-tab-settings').click();
    await page.locator('#mewmory-field-settings-search').fill('คำนำหน้าเอกสาร');
    const pointer = page.locator('#mewmory-settings-find-roles button').filter({ hasText: 'Embeddings' });
    await expect(pointer).toHaveAttribute('title', 'คำนำหน้าเอกสาร (ไม่บังคับ)');
    await pointer.click();
    await expect(page.getByText('คำนำหน้าเอกสาร (ไม่บังคับ)', { exact: true })).toBeVisible();
    await expect(page.locator('#mewmory-settings-find-roles')).toBeHidden();
});

async function generateStarterInEditor(page, provider, response, label) {
    provider.mode.reply = { choices: [{ message: { role: 'assistant', content: response }, finish_reason: 'stop' }] };
    await page.evaluate(async () => {
        const dashboard = await import('/scripts/extensions/in-chat-agents/companion/companion-dashboard.js');
        void dashboard.openCompanionDashboard();
    });
    await page.locator('dialog[open] .ica--cdash [data-action="new-companion"]').click();
    const editor = page.locator('dialog[open]:has(#ica--editor)');
    await editor.locator('#ica--editor-tab-instructions').click();
    const profile = editor.locator('#ica--editor-connectionProfile');
    // The fixture owns this saved Custom connection. Choosing it through the
    // editor exercises the named-profile request even when the main chat is offline.
    await expect(profile.locator('option[value="durable"]')).toHaveText('Durable fixture');
    await profile.selectOption('durable');
    await expect(profile).toHaveValue('durable');
    await editor.locator('#ica--editor-tab-companion').click();
    const before = provider.calls.length;
    await editor.locator('#ica--editor-companion-maker').click();
    const maker = page.locator('dialog[open]:has(#ica--companion-maker-goal)');
    await maker.locator('#ica--companion-maker-goal').fill('Local fixture goal.');
    const errors = [];
    const captureMakerError = message => {
        if (message.type() === 'error' && message.text().includes('[InChatAgents] The action could not be completed.')) errors.push(message.text());
    };
    page.on('console', captureMakerError);
    try {
        await maker.locator('.popup-button-ok').click();
        await expect.poll(() => ({
            sent: provider.calls.slice(before).some(call => call.messages?.some(message => message.role === 'user'
                && String(message.content).includes('Local fixture goal.'))),
            errors,
        }), { message: 'The Companion Maker sends the user goal through the fixture connection' })
            .toEqual({ sent: true, errors: [] });
    } finally {
        page.off('console', captureMakerError);
    }
    const preview = page.locator('dialog[open]:has(.ica--regex-editor):not(:has(#ica--editor))');
    await expect(preview.locator('.ica--editor-section strong').first()).toHaveText(label);
    await preview.locator('.popup-button-ok').click();
    await editor.locator('#ica--editor-tab-basics').click();
    return editor;
}

function readCardName(card) {
    return card.locator('.ica--card-name').evaluate(element => [...element.childNodes]
        .filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim());
}

for (const [branch, response, expected, starterOrigin] of [
    ['local fallback', 'The model did not return JSON.', 'Yoldaş Ajan', true],
    ['same-spelling model name', '{"name":"Companion Agent","prompt":"Remember the scene."}', 'Companion Agent', false],
]) {
    test('M114: generated Companion name respects ' + branch, async ({ app }) => {
        const page = await openApp(app, 'tr-tr', { seedConversation: false });
        await openAgents(page);
        const editor = await generateStarterInEditor(page, app.provider, response, expected);
        await expect(editor.locator('#ica--editor-name')).toHaveValue('Companion Agent');
        await editor.locator('.popup-button-ok').click();
        await expect(editor).toBeHidden();
        let saved;
        await expect.poll(async () => {
            saved = await page.evaluate(async () => {
                const { getAgents } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                const agent = getAgents().find(item => item.connectionProfile === 'durable' && item.name === 'Companion Agent');
                return agent && { id: agent.id, name: agent.name, starterOrigin: agent.companionStarterName === true };
            });
            return saved;
        }).toMatchObject({ name: 'Companion Agent', starterOrigin });
        const card = page.locator('.ica--agent-card[data-agent-id="' + saved.id + '"]');
        await expect.poll(() => readCardName(card)).toBe(expected);
    });
}

test('M114: a generated fallback names the card through reload and a same-spelling edit clears its origin', async ({ app }) => {
    const page = await openApp(app, 'tr-tr', { seedConversation: false });
    await openAgents(page);
    const editor = await generateStarterInEditor(page, app.provider,
        '{"prompt":"Remember the scene.","description":"Fallback fixture"}', 'Yoldaş Ajan');
    await expect(editor.locator('#ica--editor-name')).toHaveValue('Companion Agent');
    await editor.locator('.popup-button-ok').click();
    await expect(editor).toBeHidden();
    const card = page.locator('#ica--agentList .ica--agent-card').filter({ hasText: 'Fallback fixture' });
    await expect.poll(() => readCardName(card)).toBe('Yoldaş Ajan');
    const id = await card.getAttribute('data-agent-id');
    const readSavedName = () => page.evaluate(async id => {
        const { getAgentById } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const { name, companionStarterName } = getAgentById(id);
        return { name, starterOrigin: companionStarterName === true };
    }, id);
    try {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
        await openAgents(page);
        await expect.poll(() => readCardName(card)).toBe('Yoldaş Ajan');
        expect(await readSavedName()).toEqual({ name: 'Companion Agent', starterOrigin: true });
        await card.locator('.ica--btn-edit').click();
        const name = editor.locator('#ica--editor-name');
        await name.fill('Companion Agent!');
        await name.fill('Companion Agent');
        await editor.locator('.popup-button-ok').click();
        await expect.poll(() => readCardName(card)).toBe('Companion Agent');
        expect(await readSavedName()).toEqual({ name: 'Companion Agent', starterOrigin: false });
    } finally {
        await page.evaluate(async id => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            await store.deleteAgent(id);
        }, id);
    }
});

test('M114: both Mewmory profile pickers preserve Turkish fallback and raw profile names', async ({ app }) => {
    const name = 'Main  ${0} "A&B"';
    const page = await openApp(app, 'tr-tr', {
        prepare: context => context.route(/\/api\/mewmory\/config\/get$/, async route => {
            const response = await route.fetch();
            const body = await response.json();
            body.config.sharedProfileId = 'l10n-main-fixture';
            body.config.profiles = [{ id: 'l10n-main-fixture', name, model: 'fixture-model' }];
            Object.assign(body.config.roles.selector, { useShared: true, enabled: true });
            await route.fulfill({ response, json: body });
        }),
    });
    await openMewmory(page);
    await page.locator('#mewmory-tab-now').click();
    const quickOption = page.locator('#mewmory-field-now-selector-profile option[value="mewmory:shared-profile"]');
    const fallback = 'Tüm roller için profili kullanın (' + name + ')';
    await expect(quickOption).toHaveJSProperty('textContent', fallback);
    await page.locator('#mewmory-tab-settings').click();
    const settingsOption = page.locator('#mewmory-field-profile-extractor option[value="mewmory:shared-profile"]');
    await expect(settingsOption).toHaveJSProperty('textContent', fallback);
    await page.evaluate(async () => {
        const { addLocaleData, translate } = await import('/scripts/i18n.js');
        const key = 'scoped.mewmory.shared_profile';
        if (translate(null, key) !== null) throw new Error('Locale fixture cannot replace a shipped key: ' + key);
        addLocaleData('tr-tr', { [key]: 'Test: {${0}} is shared' });
    });
    await page.locator('#mewmory-tab-now').click();
    await expect(quickOption).toHaveJSProperty('textContent', 'Test: {' + name + '} is shared');
    await page.locator('#mewmory-tab-settings').click();
    await expect(settingsOption).toHaveJSProperty('textContent', 'Test: {' + name + '} is shared');
});

test('M114: Memory Shard localises only new starter text and keeps protocol tags', async ({ app }) => {
    const page = await openApp(app, 'tr-tr', { translations: {
        'scoped.ica.memory_shard_starter_events': '### 1. ${0} New event\n- Test field: ',
        'scoped.ica.memory_shard_section_notes': 'Test notes for ${0}',
    } });
    await page.evaluate(async () => {
        const { createMemoryShardEditor } = await import('/scripts/extensions/in-chat-agents/companion/memory-shard-editor.js');
        const { Popup, POPUP_TYPE } = await import('/scripts/popup.js');
        const { root, getValue } = createMemoryShardEditor({ initialContent: '# MEMORY SHARD:\n\n## Home\n\nNotes' });
        root.id = 'l10n-ms-fixture';
        root.fixtureGetValue = getValue;
        const host = document.createElement('div');
        host.className = 'ica--companion-edit-popup ica--companion-edit-popup-shard';
        host.append(root);
        void new Popup(host, POPUP_TYPE.CONFIRM, '', { wide: true, large: true }).show();
    });
    const editor = page.locator('dialog[open] #l10n-ms-fixture');
    const original = editor.locator('.ica--ms-editor-card').first();
    await expect(original.locator('.ica--ms-editor-card-heading')).toHaveText('Home');
    await expect(original.locator('.ica--ms-editor-card-preview')).toHaveText('Notes');
    await expect(editor.getByRole('textbox', { name: 'Test notes for Home', exact: true })).toHaveValue('Notes');
    await editor.locator('.ica--ms-editor-add-select').selectOption('preset:story-events');
    await editor.locator('.ica--ms-editor-add-btn').click();
    await expect(editor.getByRole('textbox', { name: 'Test notes for Story Events', exact: true }))
        .toHaveValue('### 1. [Major] New event\n- Test field: ');
    await expect(editor.getByRole('textbox', { name: 'Test notes for Home', exact: true })).toHaveValue('Notes');
    const renamed = editor.locator('.ica--ms-editor-section-heading').last();
    await renamed.fill('Main ${0} & <b>');
    await expect(editor.getByRole('textbox', { name: 'Test notes for Main ${0} & <b>', exact: true }))
        .toHaveValue('### 1. [Major] New event\n- Test field: ');
    await original.locator('.ica--ms-editor-section-heading').fill('Notes');
    await original.locator('textarea').fill('Home');
    await expect(original.locator('.ica--ms-editor-card-heading')).toHaveText('Notes');
    await expect(original.locator('.ica--ms-editor-card-preview')).toHaveText('Home');
    await editor.evaluate(async element => {
        const { createMemoryShardEditor } = await import('/scripts/extensions/in-chat-agents/companion/memory-shard-editor.js');
        const { root } = createMemoryShardEditor({ initialContent: element.fixtureGetValue() });
        root.id = element.id;
        element.replaceWith(root);
    });
    await expect(original.locator('.ica--ms-editor-card-heading')).toHaveText('Notes');
    await expect(original.locator('.ica--ms-editor-card-preview')).toHaveText('Home');
});

test('M114: the role tokenizer caption updates through the actual Mewmory autosave callback', async ({ app }) => {
    const page = await openApp(app, 'tr-tr', {
        translations: { 'scoped.mewmory.auto_tokenizer': 'Test tokenizer = ${0}.' },
        async prepare(context) {
            await context.route(/\/api\/mewmory\/config\/get$/, async route => {
                const response = await route.fetch();
                const body = await response.json();
                Object.assign(body.config.roles.embedding, {
                    provider: 'custom', profileId: '', model: 'fixture-model', tokenizer: 'auto', autoTokenizer: 'fixture-before',
                    endpoint: app.provider.url,
                });
                await route.fulfill({ response, json: body });
            });
            await context.route(/\/api\/mewmory\/config\/save$/, route => {
                const { config } = route.request().postDataJSON();
                config.revision = Number(config.revision || 0) + 1;
                config.roles.embedding.autoTokenizer = 'fixture-after';
                return route.fulfill({ json: { config } });
            });
        },
    });
    await openMewmory(page);
    await page.locator('#mewmory-tab-settings').click();
    await page.locator('#mewmory-settings-models > summary').click();
    await page.locator('#mewmory-role-embedding').click();
    const hint = page.locator('#mewmory-field-tokenizer-embedding + .mewmory-caption');
    await expect(hint).toContainText('Test tokenizer = fixture-before.');
    await page.locator('#mewmory-field-revision-embedding').fill('fixture-revision');
    await expect(hint).toContainText('Test tokenizer = fixture-after.');
});

test('M114: retained crash activity joins raw running Agent labels in the active locale', async ({ app }) => {
    const page = await openApp(app, 'tr-tr');
    const activity = await page.evaluate(async () => {
        const { openCrashReportReader } = await import('/scripts/crash-report-reader.js');
        const report = {
            id: 'localized-activity-fixture',
            lastKnownActivity: { snapshot: { mode: 'roleplay', agents: { running: [{ label: 'Proofreader' }, { label: 'Format Fixer' }] } } },
        };
        const content = openCrashReportReader({
            browserReports: { reports: [report] },
            selectedReportId: report.id,
            localizeMessage: text => text === 'Running ${0}.' ? 'Çalışıyor: ${0}.' : text,
            popup: () => {},
        });
        return content.querySelector('p[data-i18n-ignore]').textContent;
    });
    expect(activity).toContain('Çalışıyor: Proofreader ve Format Fixer.');
});
