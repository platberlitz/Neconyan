import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';

const source = readFileSync(new URL('../public/scripts/extensions/expressions/index.js', import.meta.url), 'utf8');

function slice(name) {
    const start = source.indexOf(`async function ${name}(`);
    return source.slice(start, source.indexOf('\n}\n', start) + 3);
}

const t = (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), '');

function setup(names, extra = {}) {
    let onChange;
    const element = {
        val: () => 'Nova/formal', data: () => 'Nova', empty: () => element, off: () => element, trigger: () => element,
        prop: () => element, on: (_, handler) => { onChange = handler; return element; },
    };
    const runtime = {
        console: { debug() {}, log() {}, warn() {}, error() {} }, t, formatLocaleSlots, uiText, $: () => element, encodeURIComponent,
        toastr: { info: jest.fn(), error: jest.fn(), warning: jest.fn(), success: jest.fn(), clear: jest.fn() },
        FormData, getRequestHeaders: () => ({}), getChatGeneration: () => 1, getCurrentChatId: () => 'chat',
        spriteCache: {}, inApiCall: false, extension_settings: { expressions: { api: 99 }, expressionOverrides: [] },
        getContext: () => ({ characterId: 0 }), getLastCharacterMessage: () => ({ name: 'Nova', mes: 'Hello.' }),
        captureExpressionTarget: () => ({}), rememberExpressionMessage() {}, getFolderNameByMessage: () => 'Nova',
        getSpriteFolderName: () => 'Nova', saveSettingsDebounced: jest.fn(), validateImages: async () => {},
        fetchImagesNoCache: async () => {}, refreshSpriteFolder: jest.fn(), withoutExtension: name => name.replace(/\.\w+$/, ''),
        getExpressionLabel: async () => { throw new Error('classifier offline'); }, sendExpressionCall: async () => {},
        forceUpdateVisualNovelMode() {}, ...extra,
    };
    vm.createContext(runtime);
    vm.runInContext(names.map(slice).join('\n'), runtime);
    return { runtime, change: event => onChange(event) };
}

const refused = error => async () => ({ ok: false, status: 409, json: async () => ({ error }) });

describe('Expressions says what went wrong', () => {
    test('a folder that was saved but could not be shown', async () => {
        const { runtime } = setup(['onClickExpressionOverrideButton']);
        await runtime.onClickExpressionOverrideButton();
        expect(runtime.saveSettingsDebounced).toHaveBeenCalled();
        expect(runtime.toastr.error).toHaveBeenCalledWith(expect.stringMatching(/folder was saved.*Check the folder name/), expect.any(String));
    });

    test('a folder with no character to belong to', async () => {
        const { runtime } = setup(['onClickExpressionOverrideButton'], { getFolderNameByMessage: () => null });
        await runtime.onClickExpressionOverrideButton();
        expect(runtime.toastr.warning).toHaveBeenCalledWith(expect.stringContaining('Open a chat with a character'), expect.any(String));
    });

    test('a reset that could not refresh the picture', async () => {
        const { runtime } = setup(['onClickExpressionOverrideRemoveAllButton']);
        await runtime.onClickExpressionOverrideRemoveAllButton();
        expect(runtime.toastr.error).toHaveBeenCalledWith(expect.stringMatching(/folders were reset.*Open the chat again/), expect.any(String));
    });

    test.each([
        ['has no usable pictures', { count: 0 }, [[expect.stringContaining('joy.png'), 'Upload ZIP']]],
        ['was refused', null, []],
    ])('a ZIP that %s', async (_, result, warnings) => {
        const { runtime, change } = setup(['onClickExpressionUploadPackButton'], { handleFileUpload: async () => result });
        await runtime.onClickExpressionUploadPackButton();
        await change({ target: { files: ['pack.zip'], form: { reset() {} } } });
        expect(runtime.toastr.success).not.toHaveBeenCalled();
        expect(runtime.toastr.warning.mock.calls).toEqual(warnings);
    });

    test('an upload and a delete the server refused, in its own words', async () => {
        const { runtime } = setup(['handleFileUpload', 'deleteExpressionSpriteFile', 'deleteExpressionFaces'], { fetch: refused('The picture is larger than 25 MB.') });
        const form = new FormData();
        form.append('name', 'Nova');
        expect(await runtime.handleFileUpload('/api/sprites/upload', form)).toBeNull();
        expect(runtime.toastr.error).toHaveBeenLastCalledWith('The picture is larger than 25 MB.');
        runtime.toastr.error.mockClear();
        await runtime.deleteExpressionFaces('Nova', [{ label: 'joy', fileName: 'joy.png' }]);
        expect(runtime.toastr.error).toHaveBeenLastCalledWith('The picture is larger than 25 MB.');
    });

    test('an upload that never reached the server', async () => {
        const { runtime } = setup(['handleFileUpload'], { fetch: async () => { throw new TypeError('Failed to fetch'); } });
        const form = new FormData();
        form.append('name', 'Nova');
        await runtime.handleFileUpload('/api/sprites/upload', form);
        expect(runtime.toastr.error).toHaveBeenLastCalledWith('Could not upload the image. Try again.');
    });
});

describe('Expressions captions go through the translator', () => {
    const bridge = readFileSync(new URL('../public/scripts/extensions/expressions/expression-sprite-bridge.js', import.meta.url), 'utf8');
    const catalogue = JSON.parse(readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));

    test.each([
        ['[ No custom expressions ]', source],
        ['Generating missing sprite…', bridge],
    ])('%s', (caption, code) => {
        expect(code).toContain(`t\`${caption}\``);
        expect(catalogue[caption]).toBe(caption);
    });
});
