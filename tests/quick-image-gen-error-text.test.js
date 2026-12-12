import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { collectBatchResults, createResultFailureError, getResultFailures } from '../public/scripts/extensions/quick-image-gen/lib/generation.js';
import { requestGptImageWithRouteRetry } from '../public/scripts/extensions/quick-image-gen/lib/provider-adapters.js';
import { providerError } from '../public/scripts/extensions/quick-image-gen/lib/provider-error.js';
import { replaceSelectOptions } from '../public/scripts/extensions/quick-image-gen/lib/security.js';
import { createDialogHost } from '../public/scripts/extensions/quick-image-gen/lib/st-dialogs.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';

const dictionary = new Map();
const translate = (text, key = null) => dictionary.get(key || text) ?? text;
await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    translate, t: strings => translate(strings.join('')), localizeMessage: text => translate(String(text ?? '')),
    getCurrentLocale: () => (dictionary.size ? 'de-de' : 'en'),
}));
const { shownError } = await import('../public/scripts/shown-error.js');

// Quick Image Gen is too large to load, so the functions under test are cut out of its source as they stand.
const source = fs.readFileSync(new URL('../public/scripts/extensions/quick-image-gen/index.js', import.meta.url), 'utf8');
const syntax = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
const cutFunction = (name, host) => {
    const found = syntax.body.find(row => row.id?.name === name);
    if (!found) throw new Error(`missing ${name}`);
    return vm.runInNewContext(`(${source.slice(found.start, found.end)})`, host);
};
const qigErrorText = cutFunction('qigErrorText', { shownError, translate, formatLocaleSlots });

beforeEach(() => { dictionary.clear(); });

describe('errors a service answered with', () => {
    test('providerError keeps the English message and carries its parts', () => {
        const error = providerError('Stability', 401, 'Invalid key');
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('Stability error 401: Invalid key');
        expect(error.qigProvider).toEqual({ name: 'Stability', status: 401, detail: 'Invalid key' });
        expect(providerError('ComfyUI', 500).message).toBe('ComfyUI error 500');
    });

    test('a GPT Image refusal still carries its status and data', async () => {
        const data = { error: { message: 'Slow down' } };
        await expect(requestGptImageWithRouteRetry('https://images.example/v1/images/generations', async () => ({ status: 429, data })))
            .rejects.toMatchObject({ message: 'GPT Image error 429: Slow down', status: 429, data, qigProvider: { name: 'GPT Image', status: 429, detail: 'Slow down' } });
    });

    test('a failed run passes on what the service answered, for one picture and for several', async () => {
        const first = providerError('Fal.ai', 403, 'No credit');
        const error = createResultFailureError([{ index: 0, error: first }, { index: 1, error: new Error('Other') }]);
        expect(error.message).toBe('Fal.ai error 403: No credit');
        expect(error.qigProvider).toEqual(first.qigProvider);
        expect(error.failedCount).toBe(2);
        expect(getResultFailures(error)).toHaveLength(2);
        await expect(collectBatchResults(1, async () => { throw first; })).rejects.toMatchObject({ message: first.message, qigProvider: first.qigProvider });
        expect(createResultFailureError([{ index: 0, error: new Error('Plain') }])).not.toHaveProperty('qigProvider');
    });
});

describe('qigErrorText', () => {
    test('English text equals the message', () => {
        for (const error of [providerError('Z.AI', 500, 'Busy'), providerError('ComfyUI', 500), new Error('No image in response'), new TypeError('Failed to fetch')]) {
            expect(qigErrorText(error)).toBe(error.message);
        }
        expect(qigErrorText('already in the library')).toBe('already in the library');
    });

    test('translates the frame and leaves the service\'s name and words, even when they are captions', () => {
        dictionary.set('scoped.qig.provider_error', 'Fehler ${1} von ${0}: ${2}');
        dictionary.set('scoped.qig.provider_error_short', 'Fehler ${1} von ${0}');
        dictionary.set('Default', 'Standard');
        expect(qigErrorText(providerError('Stability', 401, 'Default'))).toBe('Fehler 401 von Stability: Default');
        expect(qigErrorText(providerError('ComfyUI', 500))).toBe('Fehler 500 von ComfyUI');
        // A service that sends neither words nor a status text.
        expect(qigErrorText(providerError('ComfyUI', 500, ''))).toBe('Fehler 500 von ComfyUI');
    });

    test('any other error is looked up as a whole message', () => {
        dictionary.set('No image in response', 'Kein Bild in der Antwort');
        expect(qigErrorText(new Error('No image in response'))).toBe('Kein Bild in der Antwort');
        expect(qigErrorText(new Error('Something else'))).toBe('Something else');
    });
});

describe('texts that hold a name are marked for the page localiser', () => {
    test('the status line is marked for one text only', () => {
        const marks = new Set();
        const status = { isConnected: true, style: {}, toggleAttribute: (name, on) => { if (on) marks.add(name); else marks.delete(name); } };
        const showStatus = cutFunction('showStatus', { cachedElements: { 'qig-status': status } });
        showStatus('Loaded: Default', { finalText: true });
        expect([status.textContent, marks.has('data-i18n-ignore')]).toEqual(['Loaded: Default', true]);
        showStatus('Generating...');
        expect([status.textContent, marks.has('data-i18n-ignore')]).toEqual(['Generating...', false]);
    });

    test('only the app\'s own pool name is translated', () => {
        dictionary.set('Default', 'Standard');
        dictionary.set('Active', 'Aktiv');
        const poolLabel = cutFunction('poolLabel', { isDefaultFilterPoolName: name => name === 'Default', t: strings => translate(strings.join('')) });
        expect(poolLabel('Default')).toBe('Standard');
        expect(poolLabel('Active')).toBe('Active');
    });

    test('a question that is already translated whole marks its text, not its title', async () => {
        const shown = [];
        const host = createDialogHost({ callGenericPopup: async html => { shown.push(html); return 1; }, popupType: { CONFIRM: 1, TEXT: 2, INPUT: 3 }, popupResult: { AFFIRMATIVE: 1 } });
        await host.confirmDialog('Overwrite "Default"?', { title: 'Quick Image Gen', finalText: true });
        await host.confirmDialog('Clear all prompt history?', { title: 'Quick Image Gen' });
        expect(shown).toEqual([
            '<h3 class="qig-dialog-title">Quick Image Gen</h3><div class="qig-dialog-text" data-i18n-ignore>Overwrite "Default"?</div>',
            '<h3 class="qig-dialog-title">Quick Image Gen</h3><div class="qig-dialog-text">Clear all prompt history?</div>',
        ]);
    });

    test('a select marks the options that hold a name', () => {
        const added = [];
        const select = {
            replaceChildren() {}, appendChild: option => added.push(option),
            ownerDocument: { createElement: () => ({ attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } }) },
        };
        replaceSelectOptions(select, [{ value: '', label: 'Current settings' }, { value: 'a', label: 'Default', userText: true }], '');
        expect(added.map(option => option.attributes)).toEqual([{}, { 'data-i18n-ignore': '' }]);
    });
});
