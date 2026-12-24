import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { tableForKey } from '../public/scripts/locale-assembly.js';

// translateElement reads its table through lookupTable, which reads tableForKey and the two module tables, so all three are in the scope.
function translateElementContext(source, localeData) {
    const context = vm.createContext({ localeData, scopedData: {}, tableForKey, rememberLocalizedAttribute: jest.fn() });
    for (const name of ['lookupTable', 'translateElement']) vm.runInContext(source.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'))[0], context);
    return context;
}

describe('Neconyan native workspace module', () => {
    test('queued localisation accepts a label whose translation attribute was removed', () => {
        const source = readFileSync(new URL('../public/scripts/i18n.js', import.meta.url), 'utf8');
        const context = translateElementContext(source, { Before: 'After' });
        const element = { getAttribute: () => '[title]Before;Before', setAttribute: jest.fn(), textContent: '' };
        context.translateElement(element);
        expect(element.textContent).toBe('After');
        expect(element.setAttribute).toHaveBeenCalledWith('title', 'After');
        expect(context.rememberLocalizedAttribute).toHaveBeenCalledWith(element, { Before: 'After' }, 'title', 'After');
        element.getAttribute = () => null;
        expect(() => context.translateElement(element)).not.toThrow();
        expect(element.textContent).toBe('After');
    });
    test('a bracketed word inside a caption is not read as an attribute name', () => {
        const source = readFileSync(new URL('../public/scripts/i18n.js', import.meta.url), 'utf8');
        const key = 'Channels like [SP] use the compatible API.';
        const context = translateElementContext(source, { [key]: 'Translated [SP] caption.' });
        const element = { getAttribute: () => key, setAttribute: jest.fn(), textContent: '' };
        context.translateElement(element);
        expect(element.textContent).toBe('Translated [SP] caption.');
        expect(element.setAttribute).not.toHaveBeenCalled();
        // translateElement and getMissingTranslations must parse a spec the same way.
        expect(source.split('key.match(/^\\[([^\\]]+)\\](.+)$/s)')).toHaveLength(3);
    });
    test('multiline tooltips do not replace the control label', () => {
        const source = readFileSync(new URL('../public/scripts/i18n.js', import.meta.url), 'utf8');
        const key = 'Open checkpoint chat\nShift+Click to replace the existing checkpoint with a new one';
        const tooltip = 'Checkpoint-Chat öffnen\nUmschalt+Klick ersetzt den vorhandenen Checkpoint durch einen neuen';
        const context = translateElementContext(source, {
            [key]: tooltip,
            [`[data-tooltip]${key}`]: 'Checkpoint',
            'Open checkpoint chat': 'Checkpoint-Chat öffnen',
        });
        const element = {
            getAttribute: () => `[data-tooltip]${key};[aria-label]Open checkpoint chat`,
            setAttribute: jest.fn(),
            textContent: 'Original label',
        };
        context.translateElement(element);
        expect(element.setAttribute).toHaveBeenCalledWith('data-tooltip', tooltip);
        expect(element.setAttribute).toHaveBeenCalledWith('aria-label', 'Checkpoint-Chat öffnen');
        expect(element.textContent).toBe('Original label');
    });
    test('translates connected_text and key_saved_text attributes while ignoring non-allowlisted attributes', () => {
        const source = readFileSync(new URL('../public/scripts/i18n.js', import.meta.url), 'utf8');
        const context = translateElementContext(source, {
            'Type a message, or /? for help': 'Nachricht eingeben oder /? für Hilfe',
            'Key saved': 'Schlüssel gespeichert',
            Evil: 'Böse',
        });
        const element = {
            getAttribute: () => '[connected_text]Type a message, or /? for help;[key_saved_text]Key saved;[class]Evil;[onclick]Evil',
            setAttribute: jest.fn(),
            textContent: '',
        };
        context.translateElement(element);
        expect(element.setAttribute).toHaveBeenCalledWith('connected_text', 'Nachricht eingeben oder /? für Hilfe');
        expect(element.setAttribute).toHaveBeenCalledWith('key_saved_text', 'Schlüssel gespeichert');
        expect(element.setAttribute).not.toHaveBeenCalledWith('class', expect.anything());
        expect(element.setAttribute).not.toHaveBeenCalledWith('onclick', expect.anything());
    });
    test('links its folder helpers and exposes all native mount points', async () => {
        jest.resetModules();
        await jest.unstable_mockModule('../public/scripts/world-info.js', () => ({
            getNeconyanLorebookFolders: jest.fn(() => ({ folders: [], assignments: {} })),
            getWorldInfoEditorBookName: jest.fn(() => ''),
            updateNeconyanLorebookFolders: jest.fn(),
            world_names: [],
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-lorebook-folders.js', () => ({
            createNeconyanFolder: jest.fn(name => ({ id: 'folder-test', name })),
            moveNeconyanLorebook: jest.fn(value => value),
        }));
        await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
            t: strings => strings.join(''), getCurrentLocale: () => 'en', localizeMessage: text => String(text ?? ''), translate: text => text,
        }));
        await jest.unstable_mockModule('../public/scripts/neconyan-model-rotation.js', () => ({
            initModelRotation: jest.fn(),
            mountModelRotationPanel: jest.fn(),
        }));
        await jest.unstable_mockModule('../public/scripts/popup.js', () => ({
            callGenericPopup: jest.fn(),
            POPUP_RESULT: { AFFIRMATIVE: 1 },
            POPUP_TYPE: { CONFIRM: 2 },
        }));

        const nativeWorkspaces = await import('../public/scripts/neconyan-native-workspaces.js');
        expect(typeof nativeWorkspaces.mountNeconyanCharacterWorkspace).toBe('function');
        expect(typeof nativeWorkspaces.mountNeconyanModelWorkspace).toBe('function');
        expect(typeof nativeWorkspaces.mountNeconyanLorebookWorkspace).toBe('function');
    });
});
