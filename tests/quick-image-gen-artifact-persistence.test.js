import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { cloneSynchronizedValue, persistSynchronizedStore, persistSynchronizedStores } from '../public/scripts/extensions/quick-image-gen/lib/settings-persistence.js';
import { applyStateBeforePersistence, normalizeCharacterReferenceRecord, setCharacterProviderReferences } from '../public/scripts/extensions/quick-image-gen/lib/client-orchestration.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(repoRoot, 'public', 'scripts', 'extensions', 'quick-image-gen', 'index.js'), 'utf8').replace(/\r\n/g, '\n');

function getFunctionSource(name) {
    const marker = `function ${name}(`;
    const start = source.indexOf(marker);

    expect(start).toBeGreaterThanOrEqual(0);

    const paramsStart = source.indexOf('(', start);
    let parenDepth = 0;
    let bodyStart = -1;
    for (let index = paramsStart; index < source.length; index++) {
        if (source[index] === '(') parenDepth++;
        if (source[index] === ')') {
            parenDepth--;
            if (parenDepth === 0) {
                bodyStart = source.indexOf('{', index);
                break;
            }
        }
    }
    let depth = 0;

    for (let index = bodyStart; index < source.length; index++) {
        const char = source[index];
        if (char === '{') {
            depth++;
        } else if (char === '}') {
            depth--;
            if (depth === 0) {
                return source.slice(start, index + 1);
            }
        }
    }

    throw new Error(`Unable to find function source for ${name}`);
}

describe('Quick Image Gen artifact persistence', () => {
    test('explicit artifact saves flush server-backed backups immediately', () => {
        expect(source).toContain('let extension_settings, getContext, saveSettingsDebounced, saveSettings');
        expect(source).toContain('saveSettings = async (...args) => {');
        expect(source).toContain('return scriptModule.saveSettings(...args);');

        for (const name of ['saveBackupToSettings', 'saveLocalStoreBackupNow']) {
            const backupSource = getFunctionSource(name);
            expect(backupSource).toContain('await persistSynchronizedStore({');
            expect(backupSource).toContain('save: saveSettings,');
            expect(backupSource).toContain('acknowledge: confirmSettingsSaveEvent,');
        }
        expect(getFunctionSource('flushSettingsBackup')).toContain('await saveSettingsWithConfirmation({');
        expect(getFunctionSource('commitConfigurationStore')).toContain('await saveLocalStoreBackupNow("qig_configurations", nextStore, errorMessage, settingsChanges)');
        expect(getFunctionSource('saveConfigurationAsNow')).toContain('await commitConfigurationStore(nextStore, { activeId: record.id })');
        expect(getFunctionSource('updateSelectedConfigurationNow')).toContain('await commitConfigurationStore(configurations.map(');
        expect(getFunctionSource('deleteSelectedConfigurationNow')).toContain('await commitConfigurationStore(configurations.filter(');
        expect(getFunctionSource('importSettings')).toContain('await commitSettingsImport(data);');
        expect(getFunctionSource('commitSettingsImportNow')).toContain('await flushSettingsBackup();');
    });
});

// Exercise the real selection, snapshot, character and persistence paths with
// a small set of recipe keys, no DOM and controlled host saves.
function configurationFixture(save, acknowledge = () => true) {
    const previous = { prompt: 'Original', style: 'anime', negativePrompt: 'fog', width: 512, height: 768, proxyRefImages: ['reference'] };
    const original = [{ id: 'a', name: 'First', ...previous }, { id: 'b', name: 'Second', ...previous, prompt: 'Next' }];
    const settings = { ...previous, prompt: 'Edited', lastLoadedPresetId: 'a', _charSettingsBaseState: previous, _backupConfigurations: original };
    const next = [...original, { id: 'c', prompt: settings.prompt }];
    const values = new Map([['qig_configurations', JSON.stringify(original)]]);
    const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
    const code = [
        'const extensionName = "quick-image-gen", extension_settings = { [extensionName]: settings }, getSettings = () => settings;',
        'const BACKUP_KEYS = { qig_configurations: "_backupConfigurations" }, syncCacheIdClaimed = true;',
        'const log = () => {}, qigToast = { warning: log, error: log, success: log, info: log }, qigConfirm = () => true, t = log;',
        'const showStatus = log, hideStatus = log, setTimeout = log, updateCharacterSettingsUI = log, renderConfigurationSelect = log;',
        'const ensureFilterPoolsState = log, resetAutoGenerateCadence = log, updateQigStatusLine = log, renderContextualFilters = log;',
        'const refreshAllUI = log, saveSettingsDebounced = log, closePalettePresetMenu = log, normalizeGenerationPresetStore = log;',
        'const normalizeGenerationNumericSettings = log, normalizeInjectInsertMode = log, normalizePaletteMode = log;',
        'const getConfigurationKeys = () => Object.keys(defaultSettings), activeSynchronizedStoreMutations = new Set();',
        'const getCurrentCharStorageInfo = () => ({ storageKey: "card" }), getCurrentCharName = log, getCurrentCharOverride = () => charSettings.card;',
        'const blockMutationDuringSettingsImport = () => false, applyCharScopedState = state => Object.assign(settings, cloneCharScopedState(state));',
        'let configurations = settings._backupConfigurations, charSettings = {}, charRefImages = {}, _automationRevision = 0;',
        source.slice(source.indexOf('let charSettingsBaseState = null;'), source.indexOf('const runLatestCharSettingsLoad =')),
        'charSettingsStateInitialized = true; charSettingsBaseState = cloneCharScopedState(settings._charSettingsBaseState);',
        ...['getCurrentRefImages', 'getCharacterStoreRecord', 'getActiveConfigurationId', 'snapshotConfiguration',
            'runSynchronizedStoreMutation', 'updateSelectedConfiguration', 'setActiveConfigurationId', 'applyConfigurationRecord'].map(getFunctionSource),
        ...['runSynchronizedStoreMutations', 'persistCharacterStores', 'saveCharSettings', 'resetCharSettings',
            'loadConfiguration', 'updateSelectedConfigurationNow'].map(name => 'async ' + getFunctionSource(name)),
        getFunctionSource('cloneCharScopedState'),
        getFunctionSource('rememberCharSettingsBaseState'),
        getFunctionSource('getGlobalConfigurationSettings'),
        'async ' + getFunctionSource('saveLocalStoreBackupNow'),
        'async ' + getFunctionSource('commitConfigurationStore'),
        'return { commitConfigurationStore, rememberCharSettingsBaseState, base: () => charSettingsBaseState, records: () => configurations,',
        '    saveCharSettings, resetCharSettings, loadConfiguration, updateSelectedConfiguration, setActiveConfigurationId };',
    ].join('\n');
    const queued = Promise.withResolvers();
    const dependencies = {
        settings, localStorage: storage, defaultSettings: previous, saveSettings: save, confirmSettingsSaveEvent: acknowledge,
        cloneSynchronizedValue, persistSynchronizedStores, applyStateBeforePersistence, normalizeCharacterReferenceRecord, setCharacterProviderReferences,
        persistSynchronizedStore(options) {
            const result = persistSynchronizedStore(options);
            queued.resolve();
            return result;
        },
    };
    const api = new Function(...Object.keys(dependencies), code)(...Object.values(dependencies));
    const saveFilter = () => persistSynchronizedStore({ storage, settings, localKey: 'qig_filter_pools', backupKey: '_backupFilterPools', value: [], save });
    return { ...api, settings, original, next, previous, saveFilter, queued: queued.promise, saveAs: () => api.commitConfigurationStore(next, { activeId: 'c' }),
        local: () => JSON.parse(storage.getItem('qig_configurations')), pending: () => storage.getItem('qig_sync_pending:qig_configurations') };
}

describe('Quick Image Gen configuration transactions', () => {
    test('a rejected save compensates with the old base, selection and records', async () => {
        const writes = [];
        const fixture = configurationFixture(async () => {
            writes.push(JSON.parse(JSON.stringify(fixture.settings)));
            if (writes.length === 1) throw new Error('Rejected');
            return true;
        });
        const prior = JSON.parse(JSON.stringify(fixture.base()));
        await expect(fixture.saveAs()).resolves.toBe(false);
        expect(writes).toHaveLength(2);
        expect(writes[0]).toMatchObject({ _charSettingsBaseState: { prompt: 'Edited' }, lastLoadedPresetId: 'c', _backupConfigurations: fixture.next });
        expect(writes[1]).toMatchObject({ _charSettingsBaseState: fixture.previous, lastLoadedPresetId: 'a', _backupConfigurations: fixture.original });
        expect(fixture.settings).toMatchObject(writes[1]);
        expect(fixture.base()).toEqual(prior);
        expect(fixture.records()).toEqual(fixture.original);
        expect(fixture.local()).toEqual(fixture.original);
        expect(fixture.pending()).toBeNull();
    });

    test('an unconfirmed save keeps its local data, base, selection and retry marker', async () => {
        const fixture = configurationFixture(async () => true, () => false);
        await expect(fixture.saveAs()).resolves.toBe(true);
        expect(fixture.settings).toMatchObject({ lastLoadedPresetId: 'c', _backupConfigurations: fixture.next });
        expect(fixture.base()).toMatchObject({ ...fixture.previous, prompt: 'Edited' });
        expect(fixture.settings._charSettingsBaseState).toEqual(fixture.base());
        expect(fixture.settings._charSettingsBaseState).not.toBe(fixture.base());
        expect(fixture.records()).toEqual(fixture.next);
        expect(fixture.local()).toEqual(fixture.next);
        expect(fixture.pending()).toBe('1');
    });

    test('an Update queued behind another store saves its record without taking back the selection', async () => {
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        const writes = [];
        const fixture = configurationFixture(() => {
            writes.push({ selection: fixture.settings.lastLoadedPresetId, persisted: fixture.settings._charSettingsBaseState.prompt,
                runtime: fixture.base().prompt, record: fixture.settings._backupConfigurations[0].prompt });
            if (writes.length === 1) {
                started.resolve();
                return release.promise;
            }
            return true;
        });
        const filter = fixture.saveFilter();
        await started.promise;
        const update = fixture.updateSelectedConfiguration();
        await fixture.queued;
        await fixture.loadConfiguration('b');
        release.resolve(true);
        await Promise.all([filter, update]);
        expect(writes).toHaveLength(2);
        expect(writes[1]).toEqual({ selection: 'b', persisted: 'Next', runtime: 'Next', record: 'Edited' });
        expect(fixture.settings.lastLoadedPresetId).toBe('b');
        expect(fixture.settings._charSettingsBaseState).toMatchObject({ ...fixture.previous, prompt: 'Next' });
        expect(fixture.base()).toEqual(fixture.settings._charSettingsBaseState);
        expect(fixture.local()).toEqual([{ ...fixture.original[0], prompt: 'Edited' }, fixture.original[1]]);
        expect(fixture.settings._backupConfigurations).toEqual(fixture.local());
        expect(fixture.records()).toEqual(fixture.local());
    });

    test.each(['queued', 'saving'])('Current settings during a %s Update keeps the edited base through character reset', async phase => {
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        const fixture = configurationFixture(() => {
            started.resolve();
            return release.promise;
        });
        const edited = { ...fixture.previous, prompt: 'Edited', proxyRefImages: ['edited-image'] };
        Object.assign(fixture.settings, edited, { provider: 'proxy' });
        const filter = phase === 'queued' ? fixture.saveFilter() : null;
        const update = fixture.updateSelectedConfiguration();
        await started.promise;
        await fixture.queued;
        fixture.setActiveConfigurationId('');
        release.resolve(true);
        await Promise.all([filter, update]);

        const savedBase = fixture.settings._charSettingsBaseState;
        const runtimeBase = fixture.base();
        const records = [{ ...fixture.original[0], ...edited }, fixture.original[1]];
        expect(fixture.settings.lastLoadedPresetId).toBe('');
        expect(fixture.settings._backupConfigurations).toEqual(records);
        expect(fixture.local()).toEqual(records);
        expect(fixture.records()).toEqual(records);
        Object.assign(fixture.settings, { prompt: 'Character only', proxyRefImages: ['card-image'] });
        await fixture.saveCharSettings();
        expect(fixture.settings._backupCharSettings.card.prompt).toBe('Character only');
        await fixture.resetCharSettings();
        expect(fixture.settings.lastLoadedPresetId).toBe('');
        expect([savedBase, runtimeBase, fixture.settings, fixture.base(), fixture.settings._charSettingsBaseState])
            .toMatchObject([edited, edited, edited, edited, edited]);
    });

    test('a pending first character save cannot supply the global Update prompt or proxy reference', async () => {
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        const fixture = configurationFixture(() => {
            started.resolve();
            return release.promise;
        });
        const card = { prompt: 'Character only', proxyRefImages: ['card-image'] };
        Object.assign(fixture.settings, card, { provider: 'proxy' });
        const saveCard = fixture.saveCharSettings();
        await started.promise;
        const update = fixture.updateSelectedConfiguration();
        // Let the affirmative confirmation resume before the character write completes.
        await Promise.resolve();
        release.resolve(true);
        await Promise.all([saveCard, update]);
        expect(fixture.settings._backupCharSettings.card.prompt).toBe(card.prompt);
        expect(fixture.settings._backupCharRefImages.card.proxyRefImages).toEqual(card.proxyRefImages);
        expect(fixture.settings).toMatchObject(card);
        expect(fixture.settings._backupConfigurations).toEqual(fixture.original);
        expect(fixture.local()).toEqual(fixture.original);
        expect(fixture.records()).toEqual(fixture.original);
        expect(fixture.base()).toMatchObject(fixture.previous);
        expect(fixture.settings._charSettingsBaseState).toMatchObject(fixture.previous);
        await fixture.resetCharSettings();
        expect(fixture.settings).toMatchObject(fixture.previous);
        expect(fixture.settings._backupCharSettings).toEqual({});
        expect(fixture.settings._backupCharRefImages).toEqual({});
    });

    test('a delayed save finishes its record without replacing a newer selection and base', async () => {
        const started = Promise.withResolvers();
        const finished = Promise.withResolvers();
        const fixture = configurationFixture(() => {
            started.resolve();
            return finished.promise;
        });
        const save = fixture.saveAs();
        await started.promise;
        const selected = fixture.original[1];
        fixture.settings.lastLoadedPresetId = selected.id;
        fixture.rememberCharSettingsBaseState(selected);
        finished.resolve(true);
        await expect(save).resolves.toBe(true);
        expect(fixture.settings).toMatchObject({ lastLoadedPresetId: selected.id, _backupConfigurations: fixture.next });
        expect(fixture.base()).toMatchObject({ ...fixture.previous, prompt: selected.prompt });
        expect(fixture.settings._charSettingsBaseState).toEqual(fixture.base());
        expect(fixture.records()).toEqual(fixture.next);
        expect(fixture.local()).toEqual(fixture.next);
        expect(fixture.pending()).toBeNull();
    });
});
