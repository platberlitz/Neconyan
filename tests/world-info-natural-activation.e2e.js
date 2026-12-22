/* global document, globalThis, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(240000);

const BOOK = 'Genshin Impact';
const CARD = 'Kaveh & Alhaitham';
const LORE = {
    kaveh: 'KAVEH-SOLO-LORE: Kaveh designs the house on his own.',
    alhaitham: 'ALHAITHAM-SOLO-LORE: Alhaitham reads alone in the study.',
    sumeru: 'SUMERU-LORE: Sumeru is the nation of wisdom and rainforest.',
    pair: 'PAIR-LORE: Kaveh and Alhaitham share a house and argue about it.',
    akademiya: 'AKADEMIYA-LORE: The Akademiya has six darshans.',
};
const SOLO = ['KAVEH-SOLO-LORE', 'ALHAITHAM-SOLO-LORE'];
const MESSAGE = 'Kaveh and Alhaitham argue in Sumeru again.';

function entry(uid, comment, key, content) {
    return {
        uid, key, keysecondary: [], comment, content, constant: false, vectorized: false, selective: true, selectiveLogic: 0,
        addMemo: true, order: 100 - uid, position: 0, disable: false, excludeRecursion: false, preventRecursion: false,
        delayUntilRecursion: false, probability: 100, useProbability: true, depth: 4, group: '', groupOverride: false,
        groupWeight: 100, scanDepth: null, caseSensitive: null, matchWholeWords: null, useGroupScoring: null,
        automationId: '', role: null, sticky: 0, cooldown: 0, delay: 0, displayIndex: uid,
    };
}

const ENTRIES = {
    0: entry(0, 'Kaveh', ['Kaveh'], LORE.kaveh),
    1: entry(1, 'Alhaitham', ['Alhaitham'], LORE.alhaitham),
    2: entry(2, 'Sumeru', ['Sumeru'], LORE.sumeru),
    3: entry(3, 'Kaveh and Alhaitham', ['roommates'], LORE.pair),
    4: entry(4, 'Akademiya', [], LORE.akademiya),
};

const mainCalls = app => app.provider.calls.filter(call => call.model === MODEL);
const promptText = call => JSON.stringify(call.messages);

async function prepare(app, { phone = false, pathfinder = false, natural = { mode: 'off' }, profiles = [] } = {}) {
    const account = await app.account({ phone, activeConnection: true, seedConversation: false, configureSettings(saved) {
        saved.world_info_settings = { ...saved.world_info_settings, world_info_natural: natural };
        saved.extension_settings.connectionManager.profiles.push(...profiles);
        if (pathfinder) {
            saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, pathfinderEnabled: true, separateRecentChats: false } };
        }
    } });
    await account.post('/api/worldinfo/edit', { name: BOOK, data: { entries: ENTRIES } });
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: {
        ch_name: CARD, description: '{{char}} is one card for two Sumeru housemates.', first_mes: 'Kaveh slams the door.',
        mes_example: '', world: BOOK,
    } });
    expect(created.ok()).toBe(true);
    const avatar = await created.text();
    if (pathfinder) {
        const directory = path.join(app.dataRoot, 'default-user', 'InChatAgents');
        await fs.mkdir(directory, { recursive: true });
        await fs.writeFile(path.join(directory, 'pathfinder.json'), JSON.stringify({ id: 'pathfinder', name: 'Pawthfinder', category: 'tool',
            enabled: true, sourceTemplateId: 'tpl-pathfinder', settings: { pipelineEnabled: true, sidecarEnabled: false,
                enabledLorebooks: [BOOK], includeContextualLorebooks: false, suppressKeywordActivation: true,
                modelConnection: 'manual', modelEndpoint: 'http://127.0.0.1:8000/v1/systemone', modelOverride: 'ZefanCai/Open-Jev-9B',
                decisionMode: 'decision', decisionThreshold: 0.1 } }));
    }
    const page = await account.open({ workspace: false });
    await page.evaluate(async cardAvatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === cardAvatar), { switchMenu: false });
    }, avatar);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).chat.length)).toBeGreaterThan(0);
    return { account, page, avatar };
}

async function savedWorldInfo(account) {
    return JSON.parse((await account.post('/api/settings/get')).settings).world_info_settings;
}

async function openNaturalActivation(page) {
    await page.evaluate(async () => (await import('/scripts/world-info.js')).openWorldInfoNaturalActivation());
    const drawer = page.locator('#wiNaturalActivation');
    await expect(drawer.locator('.wi-natural')).toBeVisible();
    await expect(drawer).toHaveAttribute('data-natural-ready', 'true');
    return drawer;
}

async function excludeSoloEntries(page) {
    await page.evaluate(() => globalThis.NeconyanShell.openTab('characters', 'editor'));
    await page.evaluate(() => {
        const select = document.querySelector('#char-management-dropdown');
        select.value = document.querySelector('#set_character_world').value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const link = page.locator('dialog.popup[open]:has(.character_world_exclusions)');
    await expect(link).toBeVisible();
    await expect(link.locator('.character_world_exclusion_count')).toHaveText('0');
    await link.locator('.character_world_exclusions_button').click();
    const picker = page.locator('dialog.nn-card-exclusions-dialog[open]');
    await expect(picker).toBeVisible();
    for (const title of ['Kaveh', 'Alhaitham']) {
        const row = picker.locator('.nn-card-exclusions-entries .nn-card-exclusion-row')
            .filter({ has: page.locator('.nn-card-exclusion-title', { hasText: new RegExp(`^${title}$`) }) });
        await row.locator('input[type="checkbox"]').check();
    }
    await expect(picker.locator('.nn-card-exclusions-status')).toHaveText('Excluded for this card: 2');
    await picker.getByRole('button', { name: 'Save exclusions' }).click();
    await expect(picker).toHaveCount(0);
    await expect(link.locator('.character_world_exclusion_count')).toHaveText('2');
    await link.locator('.popup-button-ok, .popup-button-close').first().click();
    await expect(link).toHaveCount(0);
}

async function send(page, text) {
    await page.evaluate(() => {
        globalThis.NeconyanShell.closeCharacters();
        globalThis.NeconyanShell.closeWorkspace?.();
    });
    await expect(page.locator('#send_textarea')).toBeVisible();
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_textarea').press('Enter');
}

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`${viewport} Natural activation saves each choice and Pawthfinder links to it`, async ({ app }) => {
        const { account, page } = await prepare(app, { phone, pathfinder: true });
        const drawer = await openNaturalActivation(page);
        await drawer.locator('label.wi-natural-mode', { hasText: 'Random chance' }).click();
        await drawer.locator('#wi_natural_keyword_mode').selectOption('replace');
        await drawer.locator('.neo-range-input[data-for="wi_natural_chance"]').fill('40');
        await drawer.locator('.neo-range-input[data-for="wi_natural_chance"]').press('Tab');
        await drawer.locator('#wi_natural_gentle').uncheck();
        await expect.poll(async () => (await savedWorldInfo(account)).world_info_natural, { timeout: 15000 })
            .toMatchObject({ mode: 'random', keywordMode: 'replace', chance: 40, gentleIntroduction: false });
        await drawer.locator('label.wi-natural-mode', { hasText: 'Let AI choose' }).click();
        await drawer.locator('#wi_natural_model_source').selectOption('decision');
        await drawer.locator('#wi_natural_decision_preset').selectOption('jev-1.14');
        await expect(drawer.locator('[data-natural-model]')).toContainText('typesafe/jev-1.14');
        await expect.poll(async () => (await savedWorldInfo(account)).world_info_natural, { timeout: 15000 })
            .toMatchObject({ mode: 'ai', modelSource: 'decision', decisionPreset: 'jev-1.14', keywordMode: 'replace' });

        // After a reload the saved choices come back, and Pawthfinder's card reports them.
        await page.reload();
        // The same readiness allowance the fixture gives a first open.
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
        await page.waitForFunction(() => Boolean(window.SillyTavern?.getContext?.()?.characters?.length), undefined, { timeout: 60000 });
        const reopened = await openNaturalActivation(page);
        await expect(reopened.locator('input[name="wi_natural_mode"][value="ai"]')).toBeChecked();
        await expect(reopened.locator('#wi_natural_decision_preset')).toHaveValue('jev-1.14');
        await page.evaluate(() => globalThis.NeconyanAgents.openPathfinder());
        const summary = page.locator('#pf--natural-summary-state:visible');
        await expect(summary).toHaveText('Let AI choose with Jev 1.14 · up to 1 entry · replaces keywords');
        await page.locator('#pf--open-natural-activation:visible').click();
        await expect(page.locator('#wiNaturalActivation .wi-natural')).toBeVisible();
        await expect(page.locator('#wiNaturalActivation .wi-natural')).toBeInViewport();
    });

    test(`${viewport} a decision preset key can be saved and cleared in Natural activation`, async ({ app }) => {
        const { page } = await prepare(app, { phone, natural: { mode: 'ai', modelSource: 'decision', decisionPreset: '' } });
        const drawer = await openNaturalActivation(page);
        const panel = drawer.locator('[data-natural-key]');
        const input = drawer.getByLabel('API key for this preset');
        const status = panel.locator('[data-natural-key-status]');
        const clear = panel.getByRole('button', { name: 'Clear API key' });
        const preset = drawer.locator('#wi_natural_decision_preset');
        await expect(panel).toBeHidden();
        await preset.selectOption('jev-latest');
        await expect(status).toHaveText('No API key saved for api.typesafe.ai. Paste one here to use this preset.');
        await expect(clear).toBeHidden();
        await input.fill('test-decision-key');
        // Other settings redraw the form; a half-entered key must survive that.
        await drawer.locator('#wi_natural_gentle').click();
        await expect(input).toHaveValue('test-decision-key');
        await panel.getByRole('button', { name: 'Save API key' }).click();
        await expect(status).toHaveText('API key saved for api.typesafe.ai.');
        await expect(input).toHaveValue('');
        expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

        await preset.selectOption('jev-1.14');
        await expect(status).toContainText('openrouter.ai');
        await preset.selectOption('jev-latest');
        await expect(status).toHaveText('API key saved for api.typesafe.ai.');
        await clear.click();
        await expect(status).toHaveText('No API key saved for api.typesafe.ai. Paste one here to use this preset.');
        await drawer.locator('#wi_natural_model_source').selectOption('main');
        await expect(panel).toBeHidden();
    });

    // With Pawthfinder on, it retrieves every visible entry, so natural activation has nothing left to add.
    // Without it, 'Kaveh and Alhaitham' (keyword 'roommates') and the keyless Akademiya are the lore left to introduce.
    for (const [pathfinder, naturalUids] of [[false, ['3', '4']], [true, []]]) {
        test(`${viewport} excluded entries stay out of the reply with Pawthfinder ${pathfinder ? 'on' : 'off'}`, async ({ app }) => {
            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'They keep arguing.' }, finish_reason: 'stop' }] };
            const { account, page, avatar } = await prepare(app, { phone, pathfinder,
                natural: { mode: 'random', chance: 100, maxEntries: 3, keywordMode: 'keep', gentleIntroduction: false } });
            const retrievals = [];
            await page.route('**/api/in-chat-agents/pathfinder/retrieve', async route => {
                const input = route.request().postDataJSON();
                retrievals.push(input);
                const selected = input.candidates.map(candidate => candidate.id);
                await route.fulfill({ json: { protocol: 'decision', selected, text: JSON.stringify(selected), threshold: 0.1,
                    scores: input.candidates.map(candidate => ({ id: candidate.id, score: 0.9 })) } });
            });
            await excludeSoloEntries(page);
            const saved = (await savedWorldInfo(account)).world_info.cardEntryExclusions;
            expect(saved.cards.find(card => card.avatar === avatar).entries.map(item => [item.book, item.uid]))
                .toEqual([[BOOK, '0'], [BOOK, '1']]);

            await send(page, MESSAGE);
            await expect.poll(() => mainCalls(app).length, { timeout: 60000 }).toBe(1);
            await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText('They keep arguing.');
            const prompt = promptText(mainCalls(app)[0]);
            for (const hidden of SOLO) expect(prompt).not.toContain(hidden);
            for (const shown of ['SUMERU-LORE', 'PAIR-LORE', 'AKADEMIYA-LORE']) expect(prompt.split(shown).length - 1).toBe(1);
            expect(retrievals.length > 0).toBe(pathfinder);
            for (const request of retrievals) {
                const offered = JSON.stringify(request);
                for (const hidden of SOLO) expect(offered).not.toContain(hidden);
            }
            const record = await page.evaluate(async () => (await import('/script.js')).chat.at(-1).extra?.neconyan_natural_lore);
            expect(record.version).toBe(1);
            expect(record.entries.some(([book, uid]) => book === BOOK && ['0', '1'].includes(uid))).toBe(false);
            expect(record.entries.map(([, uid]) => uid).sort()).toEqual(naturalUids);
        });
    }

    test(`${viewport} Let AI choose adds its pick, and Cancel lets the reply go ahead with its keywords`, async ({ app }) => {
        let chooserReplies = 0;
        const chooserAnswer = body => {
            chooserReplies++;
            return JSON.stringify([body.messages.at(-1).content.match(/\[(c\d+)\] Akademiya/)?.[1]].filter(Boolean));
        };
        app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant',
            content: body.model === 'chooser-model' ? chooserAnswer(body) : 'They keep arguing.' }, finish_reason: 'stop' }] });
        const { page } = await prepare(app, { phone,
            natural: { mode: 'ai', keywordMode: 'replace', maxEntries: 1, modelSource: 'profile', profileId: 'chooser', gentleIntroduction: false },
            profiles: [{ id: 'chooser', name: 'Lore chooser', api: 'custom', mode: 'cc', model: 'chooser-model', 'api-url': app.provider.url }] });

        await send(page, MESSAGE);
        await expect.poll(() => mainCalls(app).length, { timeout: 60000 }).toBe(1);
        expect(chooserReplies).toBe(1);
        const chooser = app.provider.calls.find(call => call.model === 'chooser-model');
        expect(chooser.max_tokens).toBe(128);
        const first = promptText(mainCalls(app)[0]);
        expect(first).toContain('AKADEMIYA-LORE');
        expect(first).not.toContain('SUMERU-LORE');
        await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText('They keep arguing.');
        const record = await page.evaluate(async () => (await import('/script.js')).chat.at(-1).extra?.neconyan_natural_lore);
        expect(record.entries).toEqual([[BOOK, '4']]);
        expect(record.choice.keys).toEqual([JSON.stringify([BOOK, '4'])]);

        // A held chooser shows the progress toast; Cancel lets the reply go ahead with its keywords.
        app.provider.mode.hold = ['chooser-model'];
        try {
            await send(page, 'And what about Sumeru now?');
            const toast = page.locator('#toast-container .neconyan-natural-choice-toast');
            // The toast appears once the reply reaches its lorebook scan, like the reply waits above.
            await expect(toast).toContainText('Choosing lore for this reply...', { timeout: 60000 });
            await toast.getByRole('button', { name: 'Cancel' }).click();
            await expect.poll(() => mainCalls(app).length, { timeout: 60000 }).toBe(2);
            await expect(toast).toHaveCount(0);
            const second = promptText(mainCalls(app)[1]);
            expect(second).toContain('SUMERU-LORE');
            expect(second).not.toContain('AKADEMIYA-LORE');
            await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toHaveText('They keep arguing.');
            const cancelled = await page.evaluate(async () => (await import('/script.js')).chat.at(-1).extra?.neconyan_natural_lore);
            expect(cancelled).toEqual({ version: 1, entries: [] });
            expect(app.provider.calls.filter(call => call.model === 'chooser-model')).toHaveLength(2);
        } finally {
            app.provider.mode.hold = '';
            await app.release();
        }
    });
}
