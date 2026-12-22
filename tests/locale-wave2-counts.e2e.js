/* global document, localStorage, window */
import { expect, test } from '@playwright/test';
import { createSession, emptyBucket, publicBucket } from '../src/scratchpad/store.js';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

async function preview(page, captions, language = 'fr-fr') {
    await page.addInitScript(language => localStorage.setItem('language', language), language);
    await page.route(`**/locales/neconyan/${language}.json`, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), ...captions } });
    });
    await isolateSettingsSaves(page, settings => {
        settings.firstRun = false;
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
        settings.extension_settings.disabledExtensions = [...new Set([...settings.extension_settings.disabledExtensions, 'quick-image-gen'])];
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.NeconyanCrashDiagnostics?.getActivity().snapshot.ready);
}

test('Scratchpad shows scoped invalid-card reasons, reviews only valid suggestions and counts shared notes', async ({ page }) => {
    const book = 'Wave2 volume';
    const edit = fields => ({ type: 'lorebook', action: 'edit', book, uid: 0, ...fields });
    const long = 'x'.repeat(501);
    const changes = [
        edit({ content: 'Edited ferry times' }), edit({ uid: 1, content: 'Edited mooring notes' }),
        edit({ keys: 'short,' + long }), edit({ keysecondary: [long] }), edit({ outletName: 4 }), edit({ group: 5 }),
    ];
    const reply = changes.map(change => ['```scratchpad-change', JSON.stringify(change), '```'].join('\n')).join('\n');
    await page.route('**/api/scratchpad/bucket', async route => {
        const bucket = emptyBucket(route.request().postDataJSON().source);
        createSession(bucket, { assistant: 'miso', name: 'Count fixtures', messages: [{ role: 'assistant', text: reply }],
            settings: { lorebooks: [book], notes: [{ notebookId: 'sample', noteId: 'one' }, { notebookId: 'sample', noteId: 'two' }] } });
        await route.fulfill({ json: { bucket: publicBucket(bucket) } });
    });
    await page.route('**/api/scratchpad/notes/context', route => route.fulfill({ json: { notes: [], text: '' } }));
    await page.route('**/api/worldinfo/get', route => route.request().postDataJSON().name === book
        ? route.fulfill({ json: { entries: { 0: { uid: 0, key: ['ferry'], content: 'Original ferry' }, 1: { uid: 1, key: ['mooring'], content: 'Original mooring' } } } })
        : route.continue());
    await preview(page, {
        'scoped.scratchpad.lorebook_keyword_limit': 'K ${1} — ${0}',
        'scoped.scratchpad.lorebook_outlet_limit': 'O ${0}',
        'scoped.scratchpad.lorebook_group_limit': 'G ${0}',
        'scoped.count.scratchpad_review_all_other': 'Tout ${0}', 'scoped.count.scratchpad_review_other': 'Revue ${0}',
        'scoped.count.scratchpad_notes_other': 'N ${0}', 'scoped.scratchpad.general_shared_notes': 'Partage ${0}',
    });
    await page.evaluate(async book => {
        const { world_names } = await import('/scripts/world-info.js');
        world_names.push(book);
        await (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' });
    }, book);
    const invalid = page.locator('.scratchpad-change.is-invalid .scratchpad-change-reason');
    await expect(invalid).toHaveText(['K 500 — keys', 'K 500 — keysecondary', 'O 120', 'G 300']);
    const review = page.locator('.scratchpad-review-all');
    await expect(review).toHaveAccessibleName('Tout 2');
    await review.click();
    const modal = page.locator('dialog[open] .scratchpad-batch');
    await expect(modal.locator('h3')).toHaveText('Revue 2');
    await expect(modal.locator('.scratchpad-batch-item')).toHaveCount(2);
    await expect(modal.locator('input[type=checkbox]:checked')).toHaveCount(2);
    await page.locator('dialog[open] .popup-button-cancel').click();
    await page.locator('#scratchpad-tab-context').click();
    await page.locator('#scratchpad-context-tab-sharing').click();
    await expect(page.locator('.scratchpad-context-pill').filter({ hasText: /^N 2$/ })).toBeVisible();
    await expect(page.locator('[data-context-drawer=notes] .scratchpad-drawer-badge')).toHaveText('N 2');
});

test('MacroEnhanced preserves the slash pipe and forgets only saved results after confirmation', async ({ page }) => {
    await preview(page, {
        'scoped.macro_enhanced.lore_loading': 'Chargement [${0}]',
        'scoped.count.macro_forget_chat_values_other': 'Oublier ${0} ?',
        'scoped.macro_enhanced.values_forgotten': 'Oubliés ${0}',
    });
    const book = 'Save <b>$&</b>';
    const content = '<em>Save $& ${0}</em>';
    const result = await page.evaluate(async ({ book, content }) => {
        const base = '/scripts/extensions/third-party/MacroEnhanced/src/';
        const { emptyState } = await import(base + 'chat-state.js');
        const { registerCommands, setCommandsActive } = await import(base + 'commands.js');
        const { createThisChatPanel } = await import(base + 'ui/this-chat.js');
        const { indexBook } = await import(base + 'lorebook-cache.js');
        const state = Object.assign(emptyState(), { frozen: { a: { value: 'A' } }, sticky: { b: { value: 'B' } },
            rolls: { c: { value: 'C' } }, daily: { d: { value: 'D' } }, chatVars: { keep: 'literal' } });
        state.counters.swipes = 19;
        const ctx = { ...window.SillyTavern.getContext(), chatId: 'fixture', chatMetadata: { MacroEnhanced: state, variables: { ordinary: 'keep' } },
            saveMetadataDebounced() {}, loadWorldInfo: async () => null };
        window.SillyTavern.getContext = () => ctx;
        registerCommands();
        setCommandsActive(true);
        const command = `/me-lore book="${book}" Ferry`;
        const loading = await ctx.executeSlashCommandsWithOptions(command);
        indexBook(book, { entries: { 0: { uid: 0, comment: 'Ferry', content } } });
        const loaded = await ctx.executeSlashCommandsWithOptions(command);
        const panel = createThisChatPanel().element;
        panel.id = 'wave2-macro-panel';
        const live = document.createElement('div');
        live.dataset.meLive = '';
        panel.append(live);
        panel.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:9999;background:white;';
        document.body.append(panel);
        return { loading: loading.pipe, loaded: loaded.pipe };
    }, { book, content });
    expect(result).toEqual({ loading: 'Chargement [' + book + ']', loaded: content });
    // The final button in the saved-values section always affects the four result groups together.
    const all = page.locator('#wave2-macro-panel .me-value-rows').first().locator(':scope > button');
    await expect(all).toHaveCount(1);
    await all.click();
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toContainText('Oublier 4 ?');
    await dialog.locator('.popup-button-cancel').click();
    await expect(page.locator('#wave2-macro-panel .me-value-rows').first().locator('.me-value-row')).toHaveCount(4);
    await all.click();
    await dialog.locator('.popup-button-ok').click();
    await expect(page.locator('[data-me-live]').filter({ hasText: 'Oubliés 4' })).toBeAttached();
    const metadata = await page.evaluate(() => window.SillyTavern.getContext().chatMetadata);
    expect(metadata.MacroEnhanced).toMatchObject({ frozen: {}, sticky: {}, daily: {}, rolls: {}, chatVars: { keep: 'literal' }, counters: { swipes: 19 } });
    expect(metadata.variables).toEqual({ ordinary: 'keep' });
});

test('MacroEnhanced names a single missing book literally in the shipped German locale', async ({ page }) => {
    await preview(page, {}, 'de-de');
    const diagnostic = await page.evaluate(async () => {
        const ctx = window.SillyTavern.getContext();
        const book = 'Buch $&';
        const { registerCommands, setCommandsActive } = await import('/scripts/extensions/third-party/MacroEnhanced/src/commands.js');
        window.SillyTavern.getContext = () => ({ ...ctx, loadWorldInfo: async () => null });
        registerCommands();
        setCommandsActive(true);
        const result = await ctx.executeSlashCommandsWithOptions(`/me-lore book="${book}" Ferry`);
        return {
            language: ctx.getCurrentLocale(),
            scoped: ctx.translate('', 'scoped.macro_enhanced.lore_loading'),
            ordinary: ctx.translate('', 'Lorebook(s) still loading: ${0}. try again.'),
            pipe: result.pipe,
        };
    });
    expect(diagnostic).toEqual({
        language: 'de-de',
        scoped: 'Wird noch geladen: ${0}. Versuche es erneut, sobald die Lorebooks geladen sind.',
        ordinary: 'Lorebook(s) laden noch: ${0}. Versuche es erneut.',
        pipe: 'Wird noch geladen: Buch $&. Versuche es erneut, sobald die Lorebooks geladen sind.',
    });
});

test('Prompting Lab fills successful async estimates and leaves failed and host-filled modules distinct', async ({ page }) => {
    const hostCaption = 'Fourni par Neconyan';
    await preview(page, {
        'filled in by Neconyan': hostCaption,
        'scoped.count.tokens_one': 'JETON ${0}', 'scoped.count.tokens_other': 'JETONS ${0}',
    });
    await page.evaluate(async () => {
        const base = '/scripts/extensions/third-party/Neconyan-Prompting-Lab/src/';
        const storage = await import(base + 'storage.js');
        storage.__setStoreForTests(storage.createMemoryStore());
        const ctx = window.SillyTavern.getContext();
        window.SillyTavern.getContext = () => ({ ...ctx, getTokenCountAsync: async text => {
            if (text === 'broken') throw new Error('fixture');
            await new Promise(resolve => window.addEventListener('release-token-estimate', resolve, { once: true }));
            return text === 'one' ? 1 : 1234;
        } });
        const { createPresetsTab } = await import(base + 'ui/presets-tab.js');
        const tab = createPresetsTab().render();
        tab.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:9999;background:white;';
        document.body.append(tab);
    });
    const root = page.locator('.sbpl-presets-tab').last();
    const prompts = ['one', 'many', 'broken', 'host'].map(id => ({ identifier: id, name: id, content: id, marker: id === 'host', role: 'system' }));
    await root.locator('input[type=file]').setInputFiles({
        name: 'Counts.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ name: 'Counts', prompts })),
    });
    const metadata = root.locator('.sbpl-module-meta');
    await expect(metadata).toHaveCount(4);
    await expect(metadata.nth(0)).toBeEmpty();
    await expect(metadata.nth(1)).toBeEmpty();
    await expect(metadata.nth(3)).toHaveText(hostCaption);
    await page.evaluate(() => window.dispatchEvent(new Event('release-token-estimate')));
    await expect(metadata).toHaveText(['JETON 1', 'JETONS ' + (1234).toLocaleString('fr-fr'), '', hostCaption]);
});
