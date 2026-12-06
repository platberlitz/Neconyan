/* global document, localStorage, Node, window */
import { expect } from '@playwright/test';
import { addAgentFromLibrary, searchAgentList, showAllAgents } from './in-chat-agents-e2e-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';

const companionPromptTranslations = {
    'What the chat model sees': 'Sohbet modelinin gördükleri',
    'History count': 'Geçmiş sayısı',
    'Note history in the prompt: ${0}': 'Sohbet istemindeki not geçmişi: ${0}',
    'Latest ${0}': 'Son ${0}',
};
const historyCount = root => root.getByRole('spinbutton', { name: companionPromptTranslations['History count'], exact: true });

async function addFixtureTranslations(context, locale, translations) {
    if (!Object.keys(translations).length) return;
    await context.route(new RegExp('/locales/neconyan/' + locale + '\\.json(?:\\?|$)'), async route => {
        const response = await route.fetch();
        const shipped = await response.json();
        for (const key of Object.keys(translations)) {
            if (Object.hasOwn(shipped, key)) throw new Error('Locale fixture cannot replace a shipped key: ' + key);
        }
        await route.fulfill({ response, json: { ...shipped, ...translations } });
    });
}

async function openApp(app, locale, { translations = {}, phone = false, seedConversation = true, prepare = async () => {} } = {}) {
    const account = await app.account({ phone, seedConversation, contextOptions: { locale } });
    await account.context.addInitScript(language => localStorage.setItem('language', language), locale);
    await addFixtureTranslations(account.context, locale, translations);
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
        const { extension_settings } = await import('/scripts/extensions.js');
        return store.areAgentsLoaded() && (extension_settings.inChatAgents?.autoSeededTemplateIds ?? []).length > 0;
    })).toBe(true);
    // The Companions these tests make start switched off.
    await showAllAgents(page);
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
            const page = await openApp(app, 'tr-tr', { phone: device === 'phone', translations: companionPromptTranslations });
            await openAgents(page);
            const id = await addAgentFromLibrary(page, 'tpl-dice-roller-companion', 'Dice Roller');
            const original = await page.evaluate(async id => {
                const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                await store.saveAgent(id, { update: draft => ({ ...draft, enabled: true, companion: { ...draft.companion, displayMode: 'panel' } }) });
                return { id, name: store.getAgentById(id).name };
            }, id);
            try {
                await searchAgentList(page, original.name, { agentId: original.id });
                const card = page.locator('.ica--agent-card[data-agent-id="' + original.id + '"]');
                await expect(page.locator('.ica--agent-tab-heading')).toHaveText('Türler');
                await expect(historyCount(card)).toBeVisible();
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
                await expect(widget.getByRole('button', { name: 'Zar sayısını artır' })).toBeVisible();
                await widget.locator('.neco-dice-action').fill('Main ${0} <b>');
                await widget.locator('.neco-dice-roll').click();
                await expect(widget.locator('.neco-dice-outcome')).toHaveText('Başarı');
            } finally {
                await page.evaluate(async id => {
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    await store.deleteAgent(id);
                }, id);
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

async function openReturningCompanionAccount(app, { roleplay = true } = {}) {
    const account = await app.account({ contextOptions: { locale: 'tr-tr' } });
    await account.context.addInitScript(() => localStorage.setItem('language', 'tr-tr'));
    await addFixtureTranslations(account.context, 'tr-tr', companionPromptTranslations);
    const page = await account.open({ workspace: false });
    await expect(page.locator('#ica--tracker-panel')).toBeAttached();
    await expect.poll(() => page.evaluate(async () => {
        const { accountStorage } = await import('/scripts/util/AccountStorage.js');
        return Boolean(accountStorage.getItem('ica--catalogue-revision'));
    })).toBe(true);
    await page.evaluate(async () => { await (await import('/script.js')).saveSettings(); });

    const companion = (id, name, extra = {}) => ({
        id, name, enabled: true, execution: 'companion', category: 'companion', prompt: 'Record a note.',
        companion: { displayMode: 'panel', trigger: 'manual', includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 2 },
        ...extra,
    });
    const existing = await account.post('/api/in-chat-agents/list');
    const bundle = existing.find(agent => agent.sourceTemplateId === 'tpl-position-tracker-companion');
    const proofreader = existing.find(agent => agent.sourceTemplateId === 'tpl-proofreader');
    expect(bundle.name).toBe('Position Tracker');
    expect(proofreader.name).toBe('Proofreader');
    for (const agent of [
        { ...bundle, enabled: true, companion: { ...bundle.companion, displayMode: 'panel' } },
        companion('notes-host', 'History fixture'), companion('chosen-recap', 'Recap', { sourceTemplateId: 'tpl-plot-compass-companion' }),
        companion('starter', 'Companion Agent', { companionStarterName: true }), companion('unmarked', 'Companion Agent'),
        { id: 'active-recap', name: 'Recap', enabled: false, execution: 'inline', category: 'content', phase: 'post', prompt: 'Reply.' },
    ]) await account.post('/api/in-chat-agents/save', agent);

    const catalogues = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('/in-chat-agents/templates/index.json')) catalogues.push(request.url());
    });
    // Chat navigation restores the initial workspace at the end of startup, after the panel is mounted.
    await page.addInitScript(() => window.addEventListener('neconyan:ready', () => { window.companionFixtureReady = true; }, { once: true }));
    await page.reload();
    await page.waitForFunction(() => window.companionFixtureReady);
    await expect(page.locator('#ica--tracker-panel')).toBeAttached();
    if (roleplay) {
        await openCharacter(page, account.avatar);
        await page.evaluate(() => window.NeconyanShell.activateMode('roleplay'));
        await expect(page.locator('#send_textarea')).toBeVisible();
    }
    expect(catalogues).toHaveLength(0);
    const panelNames = [[bundle.id, 'Konum İzleyici'], ['chosen-recap', 'Recap'], ['starter', 'Yoldaş Ajan'], ['unmarked', 'Companion Agent']];
    const readAgent = async id => (await account.post('/api/in-chat-agents/list')).find(agent => agent.id === id);
    return { page, bundle, proofreader, catalogues, panelNames, readAgent };
}

test('pre-Wave-2 Companion panel resolves names on direct opening and keeps links searchable after saving', async ({ app }) => {
    const { page, bundle, proofreader, catalogues, panelNames, readAgent } = await openReturningCompanionAccount(app);
    await page.evaluate(async () => {
        const { chat } = await import('/script.js');
        const { setCompanionResult } = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        const agent = { id: 'orphan', name: 'Recap 20345602-939a-44c2-8522-525fb7212b0e', execution: 'companion' };
        setCompanionResult(chat[0], agent, { status: 'done', content: 'Saved note.', displayMode: 'panel' });
        (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel();
    });
    const panel = page.locator('#ica--tracker-panel');
    const section = id => panel.locator(`section[data-agent-id="${id}"]`);
    const heading = id => section(id).locator('.ica--tpanel-agent-name > span');
    for (const [id, name] of [...panelNames, ['orphan', 'Recap']]) await expect(heading(id)).toHaveText(name);
    expect(catalogues).toHaveLength(1);
    const search = panel.locator('[data-role="panel-search"]');
    for (const query of ['Konum İzleyici', 'Position Tracker']) {
        await search.fill(query);
        await expect(heading(bundle.id)).toBeVisible();
        await expect(heading('chosen-recap')).toBeHidden();
    }
    await search.fill('');

    const host = section('notes-host');
    const disclosure = host.locator('details[data-quick-prompt-settings]');
    const summary = disclosure.locator(':scope > summary');
    const count = historyCount(disclosure);
    await expect(summary).toHaveText(companionPromptTranslations['What the chat model sees']);
    await expect(disclosure).toHaveJSProperty('open', false);
    await summary.click();
    await expect(count).toBeVisible();
    await count.fill('5');
    await count.press('Tab');
    await expect.poll(async () => (await readAgent('notes-host')).companion.chatHistoryDepth).toBe(5);
    await host.locator('.ica--companion-quick-links > summary').click();
    const links = host.locator('[data-quick-group="dependencies"]');
    const candidate = links.getByRole('checkbox', { name: 'Recap', exact: true });
    await expect(links.getByRole('checkbox', { name: 'Konum İzleyici', exact: true })).toBeVisible();
    await candidate.check();
    await expect.poll(async () => (await readAgent('notes-host')).companion.dependencies).toContain('chosen-recap');
    await expect(candidate).toBeChecked();
    const filter = host.locator('[data-quick-search]');
    for (const query of ['Position Tracker', 'Konum İzleyici']) {
        await filter.fill(query);
        await expect(links.getByRole('checkbox', { name: 'Konum İzleyici', exact: true })).toBeVisible();
        await expect(candidate).toBeHidden();
    }

    await panel.locator('[data-panel-tab="agents"]').click();
    await expect(panel.locator(`[data-active-agent-id="${proofreader.id}"] .ica--tpanel-agent-toggle-name`)).toHaveText('Düzeltmen');
    const active = panel.locator('[data-active-agent-id="active-recap"]');
    await active.getByRole('button', { name: 'Etkinleştir: Recap', exact: true }).click();
    await expect(active.getByRole('button', { name: 'Devre dışı bırak: Recap', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(active.locator('.ica--tpanel-agent-toggle-badge')).toHaveText('Yanıttan sonra');
    await active.getByRole('button', { name: 'Devre dışı bırak: Recap', exact: true }).click();
    await expect(active.getByRole('button', { name: 'Etkinleştir: Recap', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await panel.locator('[data-action="panel-close"]').click();
});

test('pre-Wave-2 Companion cards, bulk actions and dashboard retain the named notes field', async ({ app }) => {
    const { page, panelNames, readAgent } = await openReturningCompanionAccount(app, { roleplay: false });
    await openAgents(page);
    for (const [id, name] of panelNames) {
        const agent = await readAgent(id);
        await searchAgentList(page, agent.name, { agentId: id });
        expect(await readCardName(page.locator(`.ica--agent-card[data-agent-id="${id}"]`))).toBe(name);
    }
    expect((await readAgent('starter')).companionStarterName).toBe(true);
    expect((await readAgent('unmarked')).companionStarterName).not.toBe(true);
    await searchAgentList(page, 'History fixture', { agentId: 'notes-host' });
    const card = page.locator('.ica--agent-card[data-agent-id="notes-host"]');
    await expect(historyCount(card)).toHaveValue('2');
    await historyCount(card).fill('5');
    await historyCount(card).press('Tab');
    await expect.poll(async () => (await readAgent('notes-host')).companion.chatHistoryDepth).toBe(5);
    await card.locator('.ica--card-toggle').click();
    await expect(card.locator('.ica--companion-quick-paused-summary')).toContainText('Sohbet istemindeki not geçmişi: Son 5');
    await card.locator('.ica--card-toggle').click();
    await historyCount(card).fill('');
    await historyCount(card).press('Tab');
    await expect.poll(async () => (await readAgent('notes-host')).companion.includeAllChatHistory).toBe(true);
    await card.locator('.ica--card-toggle').click();
    await expect(card.locator('.ica--companion-quick-paused-summary')).toContainText('Sohbet istemindeki not geçmişi: Tümü');
    await card.locator('.ica--card-toggle').click();
    await page.locator('#ica--selectMode').click();
    await card.locator('.ica--card-select').check();
    await expect(historyCount(page.locator('.ica--bulk-history'))).toBeVisible();
    await page.locator('#ica--bulkCancel').click();
    await page.locator('#ica--moreTools > summary').click();
    await page.locator('#ica--companionsDashboard').click();
    const dashboard = page.locator('dialog[open] .ica--cdash-row[data-agent-id="notes-host"]');
    await expect(historyCount(dashboard)).toHaveValue('');
});

test('pre-Wave-2 Companion activity opens from the wand before the bundled name catalogue arrives', async ({ app }) => {
    const { page, catalogues } = await openReturningCompanionAccount(app);
    let releaseCatalogue;
    const gate = new Promise(resolve => { releaseCatalogue = resolve; });
    await page.route('**/in-chat-agents/templates/index.json*', async route => {
        await gate;
        await route.continue();
    });
    const dashboard = page.locator('dialog[open] .ica--cdash-row[data-agent-id="notes-host"]');
    const links = dashboard.locator('[data-quick-group="dependencies"]');
    try {
        // Loading Roleplay clicks and focuses the composer after painting the messages.
        // That click dismisses an already-open wand, so wait for the normal focus transfer.
        await expect(page.locator('#send_textarea')).toBeFocused();
        await page.locator('#extensionsMenuButton').click();
        const wand = page.locator('#extensionsMenu');
        await expect(wand).toBeVisible();
        await wand.locator('#ica_companions_wand_item').click();
        await dashboard.locator('.ica--companion-quick-links > summary').click();
        await expect(links.getByRole('checkbox', { name: 'Position Tracker', exact: true })).toBeVisible();
        await expect(links.getByRole('checkbox', { name: 'Recap', exact: true })).toBeVisible();
    } finally {
        releaseCatalogue();
    }
    await expect(links.getByRole('checkbox', { name: 'Konum İzleyici', exact: true })).toBeVisible();
    await expect(links.getByRole('checkbox', { name: 'Recap', exact: true })).toBeVisible();
    expect(catalogues).toHaveLength(1);
});

for (const [lang, skipped, proposed] of [
    ['en', 'Original chat passages already in the model’s input: 3 skipped.',
        'Original chat passages this selection would skip because they’re already in the model’s input: 4. If the chat text changes before sending, Recall may use a backup memory block.'],
    ['tr-tr', 'Modelin girdisinde zaten bulunan özgün sohbet pasajları: 3 tanesi atlandı.',
        'Modelin girdisinde zaten bulunduğu için bu seçimin atlayacağı özgün sohbet pasajları: 4. Göndermeden önce sohbet metni değişirse Anımsama yedek bir anı bloğu kullanabilir.'],
]) {
    test(`Mewmory Recall uses both complete diagnostics captions (${lang})`, async ({ app }) => {
        const page = await openApp(app, lang);
        await openMewmory(page);
        const recallTab = page.locator('#mewmory-tab-recall');
        await recallTab.click();
        await expect(recallTab).toBeEnabled();
        const pane = page.locator('#mewmory-pane-recall');
        await pushRecall(page, { alreadyPresentSkipped: 3 });
        await expect(pane.getByText(skipped, { exact: true })).toBeVisible();
        await pushRecall(page, { proposedPassagesSkipped: 4 });
        await expect(pane.getByText(proposed, { exact: true })).toBeVisible();
    });
}

test('Mewmory share captions reflect Archive results and clear after a rejected retry', async ({ app }) => {
    const events = ['event:share-one', 'event:share-two'];
    const entity = 'entity:share-fixture';
    const shareRoute = /\/api\/mewmory\/share$/;
    const page = await openApp(app, 'en');
    await openMewmory(page);
    await page.evaluate(async ({ events, entity }) => {
        const { changeMewmory, mewmory, refreshMewmory } = await import('/scripts/mewmory/index.js');
        await refreshMewmory(undefined, { force: true });
        if (!mewmory.view.enabled) await changeMewmory('enabled', { enabled: true });
        const source = mewmory.view.sources.find(source => source.type === 'chat');
        const refs = [{ id: source.id, revision: source.revision }];
        for (const [index, id] of events.entries()) {
            await changeMewmory('record/save', { record: { id, kind: 'event', text: `Share example ${index + 1}`, refs, evidenceStatus: 'established' } });
        }
        await changeMewmory('record/save', { record: {
            id: entity, entityId: 'npc:share-fixture', kind: 'entity', name: 'Share fixture NPC', text: 'A witness to the example events.', refs,
        } });
    }, { events, entity });

    const archive = page.locator('#mewmory-tab-archive');
    const story = page.locator('#mewmory-tab-story');
    const shared = page.locator('#mewmory-shared');
    const notice = shared.locator(':scope > p.mewmory-caption[data-i18n-ignore]');
    const shareAction = page.locator('#mewmory-field-archive-bulk');
    const openStory = async () => {
        await story.click();
        await expect(shared).toBeVisible();
    };
    const tick = async selectedIds => {
        await archive.click();
        await expect(archive).toBeEnabled();
        for (const id of [...events, entity]) {
            await page.locator(`[id="mewmory-tick-${id}"]`).setChecked(selectedIds.includes(id));
        }
    };
    const share = async (selectedIds, expected) => {
        await tick(selectedIds);
        const [response] = await Promise.all([page.waitForResponse(shareRoute), shareAction.selectOption('share')]);
        expect(response.request().postDataJSON().ids).toEqual(selectedIds);
        expect(response.status()).toBe(200);
        expect(await response.json()).toEqual(expected);
        await openStory();
        await expect(notice).toBeVisible();
    };

    await openStory();
    await expect(notice).toHaveCount(0);
    await share(events.slice(0, 1), { shared: 1, skipped: 0 });
    const previousNotice = await notice.textContent();

    await tick([entity]);
    const pending = Promise.withResolvers();
    const release = Promise.withResolvers();
    const holdRejection = async route => {
        pending.resolve(route.request().postDataJSON().ids);
        await release.promise;
        await route.continue();
    };
    await page.route(shareRoute, holdRejection);
    try {
        await shareAction.selectOption('share');
        expect(await pending.promise).toEqual([entity]);
        await expect(story).toBeDisabled();
        const archivePane = page.locator('#mewmory-pane-archive');
        await expect(archivePane).toBeVisible();
        await expect(archivePane.getByText(previousNotice, { exact: true })).toHaveCount(0);
        const rejected = page.waitForResponse(shareRoute);
        release.resolve();
        expect((await rejected).status()).toBe(400);
        await expect(page.locator('.mewmory-heading .mewmory-status[data-error="true"]'))
            .toHaveText('Only facts, events, relationships, knowledge and promises can be shared.');
    } finally {
        release.resolve();
        await page.unroute(shareRoute, holdRejection);
    }
    await openStory();
    // Check the retry before pinning its wording so the same assertion can reproduce the stale notice on the preview.
    await expect(notice, 'Story clears the previous success after the rejected share').toHaveCount(0);

    const singular = 'Memory shared. You can now bring it into any other chat that shares a character with this one.';
    const plural = '2 memories shared. You can now bring them into any other chat that shares a character with this one.';
    const skipped = 'Skipped 1 of the selected memories. Only facts, events, relationships, knowledge and promises can be shared. In a group, every character must have heard the lines the memory came from.';
    await share(events.slice(0, 1), { shared: 1, skipped: 0 });
    await expect(notice).toHaveJSProperty('textContent', singular);
    await share(events, { shared: 2, skipped: 0 });
    await expect(notice).toHaveJSProperty('textContent', plural);
    await share([...events, entity], { shared: 2, skipped: 1 });
    await expect(notice).toHaveJSProperty('textContent', `${plural} ${skipped}`);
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
    // This loads the app twice and drives the Companion Maker, which takes about 30 seconds on a busy runner.
    test.setTimeout(60000);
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

for (const [lang, label, missingName] of [
    ['en', 'Use the shared profile', 'Saved profile'],
    ['tr-tr', 'Ortak profili kullan', 'Kayıtlı profil'],
]) {
    test(`both Mewmory profile pickers preserve raw names and localized fallbacks (${lang})`, async ({ app }) => {
        const fixtureId = 'l10n-main-fixture';
        let name = 'Main  ${0} "A&B"';
        let sharedProfileId = fixtureId;
        let revisionOffset = 0;
        const page = await openApp(app, lang, {
            prepare: context => context.route(/\/api\/mewmory\/config\/get$/, async route => {
                const response = await route.fetch();
                const body = await response.json();
                body.config.revision += revisionOffset;
                body.config.sharedProfileId = sharedProfileId;
                body.config.profiles = [{ id: fixtureId, name, model: 'fixture-model' }];
                Object.assign(body.config.roles.selector, { useShared: true, enabled: true });
                await route.fulfill({ response, json: body });
            }),
        });
        await openMewmory(page);
        const expectOption = async (tab, selectId, expected) => {
            const tabButton = page.locator(`#mewmory-tab-${tab}`);
            await tabButton.click();
            await expect(tabButton).toBeEnabled();
            if (tab === 'settings') {
                const models = page.locator('#mewmory-settings-models');
                if (!await models.evaluate(element => element.open)) await models.locator('summary').click();
            }
            const select = page.locator(`#mewmory-field-${selectId}`);
            await expect(select).toBeVisible();
            await expect(select.locator('option[value="mewmory:shared-profile"]')).toHaveJSProperty('textContent', expected);
        };
        const expectNow = expected => expectOption('now', 'now-selector-profile', expected);
        const expectSettings = expected => expectOption('settings', 'profile-extractor', expected);
        const refreshConfig = async () => {
            revisionOffset++;
            await page.evaluate(async () => {
                const { refreshMewmory } = await import('/scripts/mewmory/index.js');
                await refreshMewmory(undefined, { force: true });
            });
        };

        await expectNow(`${label} (${name})`);
        await expectSettings(`${label} (${name})`);
        name = 'Updated  "B&A" ${0}';
        await refreshConfig();
        await expectNow(`${label} (${name})`);
        await expectSettings(`${label} (${name})`);

        sharedProfileId = 'l10n-missing-fixture';
        await refreshConfig();
        await expectNow(`${label} (${missingName})`);
        await expectSettings(label);

        if (lang === 'tr-tr') {
            expect(await page.evaluate(async () => {
                const { translate } = await import('/scripts/i18n.js');
                return translate(null, 'scoped.mewmory.shared_profile');
            })).toBe('Ortak profili kullan (${0})');
            sharedProfileId = fixtureId;
            await refreshConfig();
            await expectNow(`Ortak profili kullan (${name})`);
            await expectSettings(`Ortak profili kullan (${name})`);
        }
    });
}

test('M114: Memory Shard localises only new starter text and keeps protocol tags', async ({ app }) => {
    const page = await openApp(app, 'tr-tr');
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
    await expect(editor.getByRole('textbox', { name: 'Home notları', exact: true })).toHaveValue('Notes');
    await editor.locator('.ica--ms-editor-add-select').selectOption('preset:story-events');
    await editor.locator('.ica--ms-editor-add-btn').click();
    await expect(editor.getByRole('textbox', { name: 'Story Events notları', exact: true }))
        .toHaveValue('### 1. [Major] Olay Başlığı (Konum)\n- Ne oldu: \n- Sonrası: ');
    await expect(editor.getByRole('textbox', { name: 'Home notları', exact: true })).toHaveValue('Notes');
    const renamed = editor.locator('.ica--ms-editor-section-heading').last();
    await renamed.fill('Main ${0} & <b>');
    await expect(editor.getByRole('textbox', { name: 'Main ${0} & <b> notları', exact: true }))
        .toHaveValue('### 1. [Major] Olay Başlığı (Konum)\n- Ne oldu: \n- Sonrası: ');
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
    await expect(hint).toContainText('Otomatik seçeneği fixture-before kullanır.');
    await page.locator('#mewmory-field-revision-embedding').fill('fixture-revision');
    await expect(hint).toContainText('Otomatik seçeneği fixture-after kullanır.');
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
