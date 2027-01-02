/* global globalThis */
import { describe, test, expect, jest, beforeEach, afterEach } from '@jest/globals';

describe('Guided Generations settings migration', () => {
    let extensionSettings;
    let saveSettingsDebounced;

    beforeEach(async () => {
        jest.resetModules();

        extensionSettings = {};
        saveSettingsDebounced = jest.fn();

        await jest.unstable_mockModule('../public/script.js', () => ({
            saveSettingsDebounced,
            eventSource: { on: jest.fn() },
            event_types: {},
        }));
        await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({
            extensionNames: [],
            extension_settings: extensionSettings,
            renderExtensionTemplateAsync: jest.fn(async () => ''),
        }));
        await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: String.raw }));
        await jest.unstable_mockModule('../public/scripts/extensions/guided-generations/scripts/shared.js', () => ({
            extensionName: 'guided-generations',
            flushActiveGuides: jest.fn(async () => []),
            getActiveGuides: jest.fn(() => []),
            getPresetsForApiType: jest.fn(async () => []),
            getProfileApiType: jest.fn(async () => ''),
            getProfileList: jest.fn(async () => []),
            resolveStoredProfile: jest.fn(() => null),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions/guided-generations/scripts/guidedCorrection.js', () => ({
            guidedCorrection: jest.fn(),
            guidedRegenerate: jest.fn(),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions/guided-generations/scripts/guidedImpersonate.js', () => ({
            guidedImpersonate: jest.fn(),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions/guided-generations/scripts/guidedResponse.js', () => ({
            guidedResponse: jest.fn(),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions/guided-generations/scripts/guidedSwipe.js', () => ({
            guidedSwipe: jest.fn(),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions/guided-generations/scripts/legacyForkWarning.js', () => ({
            markOldExtensionWarningDismissed: jest.fn(),
            shouldWarnOldExtensionDeprecated: jest.fn(() => false),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions/guided-generations/scripts/simpleSend.js', () => ({
            simpleSend: jest.fn(),
        }));
    });

    test('removes legacy GGSystemPrompt values migrated into native settings', async () => {
        extensionSettings['GuidedGenerations-Extension'] = {
            promptGuidedResponse: 'GGSystemPrompt',
            promptGuidedSwipe: 'GGSytemPrompt',
            promptGuidedCorrection: 'custom correction: {{input}}',
            promptImpersonate1st: 'GGSytemPrompt',
            presetImpersonate1st: 'GGSytemPrompt',
        };

        const { defaultSettings, loadSettings } = await import('../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations']).toMatchObject({
            _migrated: true,
            promptGuidedResponse: defaultSettings.promptGuidedResponse,
            promptGuidedSwipe: defaultSettings.promptGuidedSwipe,
            promptGuidedCorrection: 'custom correction: {{input}}',
            promptImpersonate1st: defaultSettings.promptImpersonate1st,
            presetImpersonate1st: '',
        });
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('cleans stale legacy preset references after the migration marker already exists', async () => {
        extensionSettings['guided-generations'] = {
            _migrated: true,
            promptGuidedResponse: 'keep this custom prompt: {{input}}',
            presetImpersonate1st: 'GGSystemPrompt',
            presetGuidedSwipe: 'GGSytemPrompt',
        };

        const { loadSettings } = await import('../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations'].promptGuidedResponse).toBe('keep this custom prompt: {{input}}');
        expect(extensionSettings['guided-generations'].presetImpersonate1st).toBe('');
        expect(extensionSettings['guided-generations'].presetGuidedSwipe).toBeUndefined();
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('keeps valid custom presets and prompts unchanged', async () => {
        extensionSettings['guided-generations'] = {
            promptGuidedResponse: 'use my custom guide: {{input}}',
            presetImpersonate1st: 'My Custom Preset',
        };

        const { loadSettings } = await import('../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations'].promptGuidedResponse).toBe('use my custom guide: {{input}}');
        expect(extensionSettings['guided-generations'].presetImpersonate1st).toBe('My Custom Preset');
        expect(saveSettingsDebounced).not.toHaveBeenCalled();
    });

    test('adds an empty helper prefill setting by default without forcing a save', async () => {
        const { loadSettings } = await import('../public/scripts/extensions/guided-generations/index.js');

        loadSettings();

        expect(extensionSettings['guided-generations'].helperPrefillMessages).toBe('');
        expect(extensionSettings['guided-generations'].showGuidedRegenerate).toBe(true);
        expect(extensionSettings['guided-generations'].promptGuidedRegenerate).toContain('{{input}}');
        expect(extensionSettings['guided-generations'].depthPromptGuidedRegenerate).toBe(0);
        expect(saveSettingsDebounced).not.toHaveBeenCalled();
    });

    describe('settings shortcuts', () => {
        let elements;
        let handlers;

        class FakeElement {
            constructor() { Object.assign(this, { children: [], dataset: {}, attributes: {}, listeners: {}, classList: { toggle() {} } }); }
            get firstElementChild() { return this.children[0] ?? null; }
            set innerHTML(_value) { this.children = []; }
            append(...children) { this.children.push(...children); children.forEach(child => { child.parentElement = this; }); }
            prepend(child) { this.children.unshift(child); child.parentElement = this; }
            replaceChildren(...children) { this.children = children; }
            insertAdjacentElement(_position, element) { elements.push(element); }
            setAttribute(name, value) { this.attributes[name] = value; }
            getAttribute(name) { return this.attributes[name] ?? null; }
            addEventListener(name, listener) { this.listeners[name] = listener; }
            remove() { this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
            contains() { return false; }
        }

        const find = (id, list = elements) => list.reduce((found, element) => found ?? (element.id === id ? element : find(id, element.children)), null);

        beforeEach(async () => {
            const named = id => Object.assign(new FakeElement(), { id });
            elements = ['send_form', 'nonQRFormItems', 'extensionsMenu', 'extensions_settings'].map(named);
            find('extensionsMenu').append(named('another_entry'));
            handlers = {};
            globalThis.document = {
                body: {},
                createElement: () => new FakeElement(),
                getElementById: id => find(id),
                addEventListener() {},
            };
            globalThis.HTMLButtonElement = FakeElement;
            globalThis.window = { setTimeout() {} };
            globalThis.NeconyanShell = { openExtensionSettings: jest.fn() };
            const { eventSource, event_types } = await import('../public/script.js');
            event_types.EXTENSION_DISABLED = 'extension_disabled';
            eventSource.on.mockImplementation((name, handler) => { handlers[name] = handler; });
        });

        afterEach(() => {
            delete globalThis.document;
            delete globalThis.HTMLButtonElement;
            delete globalThis.window;
            delete globalThis.NeconyanShell;
        });

        const rowIds = () => find('gg-action-button-container').children[1].children.map(button => button.id);

        test('a named gear is the last Guided button and goes when every button is hidden', async () => {
            const { loadSettings, updateExtensionButtons } = await import('../public/scripts/extensions/guided-generations/index.js');
            loadSettings();
            updateExtensionButtons();

            expect(rowIds().slice(-2)).toEqual(['gg_response_button', 'gg_settings_button']);
            const gear = find('gg_settings_button');
            expect([gear.title, gear.attributes['aria-label']]).toEqual(['Guided Generations settings', 'Guided Generations settings']);
            gear.listeners.click({ preventDefault() {} });
            expect(globalThis.NeconyanShell.openExtensionSettings).toHaveBeenCalledWith('guided-generations');

            const settings = extensionSettings['guided-generations'];
            for (const key of Object.keys(settings).filter(key => key.startsWith('show'))) settings[key] = false;
            updateExtensionButtons();
            expect(rowIds()).toEqual([]);
        });

        test('the gear steps aside when it would start a second line', async () => {
            const { loadSettings, updateExtensionButtons } = await import('../public/scripts/extensions/guided-generations/index.js');
            loadSettings();
            const container = Object.assign(new FakeElement(), { id: 'gg-action-button-container' });
            elements.push(container);
            let room = false;
            Object.defineProperty(container, 'offsetHeight', { get: () => find('gg_settings_button').hidden || room ? 36 : 72 });

            updateExtensionButtons();
            expect(find('gg_settings_button').hidden).toBe(true);
            room = true;
            updateExtensionButtons();
            expect(find('gg_settings_button').hidden).toBe(false);
        });
    });
});
