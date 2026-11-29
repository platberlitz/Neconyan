/* global globalThis */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { BROWSER_LANGUAGE, LANGUAGE_CHOICE_KEY, initialLanguageChoice, isNewLanguageInstallation, readLanguageChoice, writeLanguageChoice, saveLanguagePreference, effectiveLanguagePreference } from '../public/scripts/page-locale.js';

const codes = ['de-de', 'it-it', 'pt-br', 'zh-cn', 'zh-tw'];
const german = ['de', 'en-US', 'en'];

test('existing and ambiguous users retain the pre-C8 effective language', () => {
    for (const languages of [german, ['de-AT'], ['nb', 'de-DE'], ['en-US', 'de']]) {
        const result = initialLanguageChoice(null, languages, codes);
        assert.equal(result.locale, 'en');
        assert.equal(result.prompt, result.suggested !== 'en');
    }
    for (const code of ['de-de', 'it-it', 'zh-cn', 'zh-tw']) {
        const result = initialLanguageChoice(null, [code, 'en'], codes);
        assert.equal(result.locale, code);
        assert.equal(result.prompt, false);
    }
});

test('unmarked profiles keep their historical first-tag match and offer Brazilian Portuguese where appropriate', () => {
    assert.deepEqual(initialLanguageChoice(null, ['Pt-PT', 'en'], codes), {
        locale: 'pt-br', suggested: 'pt-br', prompt: false, record: { mode: 'legacy', locale: 'pt-br', handled: true },
    });
    for (const language of ['pt-BR', 'pt', 'pt-AO']) {
        assert.deepEqual(initialLanguageChoice(null, [language, 'en'], codes), {
            locale: 'en', suggested: 'pt-br', prompt: true, record: { mode: 'legacy', locale: 'en', handled: false },
        });
        assert.deepEqual(initialLanguageChoice(null, [language, 'en'], codes, { newInstallation: true }), {
            locale: 'pt-br', suggested: 'pt-br', prompt: false, record: { mode: 'browser', locale: 'pt-br', handled: true },
        });
    }
});

test('saved Portuguese keys and records keep their precedence, mode and acknowledgement', () => {
    for (const mode of ['fixed', 'legacy']) {
        for (const handled of [true, false]) {
            const record = { mode, locale: 'Pt-Pt', handled };
            assert.deepEqual(initialLanguageChoice(null, ['en'], codes, { record }), {
                locale: 'pt-br', suggested: 'en', prompt: false, record: { ...record, locale: 'pt-br' },
            });
            for (const [stored, browser, locale] of [
                ['pt-pt', ['en'], 'pt-br'], ['Pt-pT', ['en'], 'pt-br'], ['en', ['pt-BR'], 'en'],
                [BROWSER_LANGUAGE, ['it'], 'it-it'], [BROWSER_LANGUAGE, ['pt-BR'], 'pt-br'],
            ]) {
                const result = initialLanguageChoice(stored, browser, codes, { record });
                assert.deepEqual([result.locale, result.prompt, result.record], [locale, false, null]);
            }
        }
    }
    const record = { mode: 'browser', locale: 'pt-pt', handled: true };
    assert.equal(initialLanguageChoice(null, ['pt-PT'], codes, { record }).locale, 'pt-br');
    assert.equal(initialLanguageChoice(null, ['it'], codes, { record }).locale, 'it-it');
});

test('only positively identified new settings follow broader browser matching automatically', () => {
    const defaults = JSON.parse(fs.readFileSync(new URL('../default/content/settings.json', import.meta.url)));
    assert.equal(isNewLanguageInstallation({ settings: JSON.stringify(defaults) }), true);
    for (const settings of [{}, { firstRun: true }, { firstRun: false }, { accountStorage: { 'NeconyanTutorialStatus.v1': 'skipped' } }]) {
        assert.equal(isNewLanguageInstallation({ settings: JSON.stringify(settings) }), false);
    }
    assert.equal(isNewLanguageInstallation({ settings: '{bad' }), false);
    const result = initialLanguageChoice(null, german, codes, { newInstallation: true });
    assert.equal(result.locale, 'de-de');
    assert.equal(result.prompt, false);
    assert.equal(result.record.mode, 'browser');
});

test('saved English, other languages and explicit browser mode always win without a prompt', () => {
    for (const [stored, expected] of [['en', 'en'], ['it-it', 'it-it'], [BROWSER_LANGUAGE, 'de-de'], ['obsolete', 'en']]) {
        const result = initialLanguageChoice(stored, german, codes);
        assert.equal(result.locale, expected);
        assert.equal(result.prompt, false);
    }
});

test('legacy retention and dismissal survive reloads and later browser changes', () => {
    const pending = initialLanguageChoice(null, german, codes).record;
    assert.equal(initialLanguageChoice(null, ['it'], codes, { record: pending }).locale, 'en');
    assert.equal(initialLanguageChoice(null, ['it'], codes, { record: pending }).prompt, true);
    const dismissed = { mode: 'fixed', locale: 'en', handled: true };
    const result = initialLanguageChoice(null, ['it'], codes, { record: dismissed, newInstallation: true });
    assert.equal(result.locale, 'en');
    assert.equal(result.prompt, false);
    const translated = initialLanguageChoice(null, ['de-DE'], codes).record;
    assert.equal(initialLanguageChoice(null, ['en-US'], codes, { record: translated }).locale, 'de-de');
});

test('new automatic profiles and explicit browser choices follow later browser changes', () => {
    const record = initialLanguageChoice(null, german, codes, { newInstallation: true }).record;
    assert.equal(initialLanguageChoice(null, ['it'], codes, { record }).locale, 'it-it');
    assert.equal(initialLanguageChoice(BROWSER_LANGUAGE, ['en-US', 'de'], codes).locale, 'en');
    assert.equal(initialLanguageChoice(BROWSER_LANGUAGE, ['zh-Hant-CN'], codes).locale, 'zh-tw');
});

function withStorage(storage, fn) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    try { fn(); } finally {
        if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
        else delete globalThis.localStorage;
    }
}

test('sign-in and app share explicit preference and acknowledgement persistence', () => {
    const values = new Map();
    withStorage({ getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }, () => {
        saveLanguagePreference('');
        assert.equal(values.get('language'), BROWSER_LANGUAGE);
        assert.equal(readLanguageChoice().handled, true);
        saveLanguagePreference('en');
        assert.equal(effectiveLanguagePreference(), 'en');
        assert.equal(JSON.parse(values.get(LANGUAGE_CHOICE_KEY)).locale, 'en');
        saveLanguagePreference('Pt-pT');
        assert.equal(values.get('language'), 'pt-br');
        assert.deepEqual(JSON.parse(values.get(LANGUAGE_CHOICE_KEY)), { mode: 'fixed', locale: 'pt-br', handled: true });
    });
});

test('reading and writing a legacy acknowledgement preserves its mode and handled flag', () => {
    const record = { mode: 'legacy', locale: 'PT-PT', handled: false };
    const values = new Map([[LANGUAGE_CHOICE_KEY, JSON.stringify(record)]]);
    withStorage({ getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }, () => {
        const canonical = { ...record, locale: 'pt-br' };
        assert.deepEqual(readLanguageChoice(), canonical);
        assert.equal(effectiveLanguagePreference(), 'pt-br');
        assert.equal(values.has('language'), false);
        writeLanguageChoice(record);
        assert.deepEqual(JSON.parse(values.get(LANGUAGE_CHOICE_KEY)), canonical);
    });
});

test('each explicit Portuguese write can survive the other failing', () => {
    for (const failedKey of ['language', LANGUAGE_CHOICE_KEY]) {
        const values = new Map();
        withStorage({ getItem: key => values.get(key) ?? null, setItem: (key, value) => {
            if (key === failedKey) throw new Error('blocked');
            values.set(key, value);
        } }, () => {
            assert.doesNotThrow(() => saveLanguagePreference('pt-pt'));
            assert.equal(values.has(failedKey), false);
            assert.equal(effectiveLanguagePreference(), 'pt-br');
            if (failedKey === 'language') assert.equal(JSON.parse(values.get(LANGUAGE_CHOICE_KEY)).locale, 'pt-br');
            else assert.equal(values.get('language'), 'pt-br');
        });
    }
});

test('the preference and acknowledgement each survive a failure reading the other key', () => {
    for (const failedKey of ['language', LANGUAGE_CHOICE_KEY]) {
        withStorage({ getItem: key => {
            if (key === failedKey) throw new Error('blocked');
            return key === 'language' ? 'Pt-pT' : JSON.stringify({ mode: 'fixed', locale: 'pt-pt', handled: true });
        } }, () => assert.equal(effectiveLanguagePreference(), 'pt-br'));
    }
});

test('acknowledgement still preserves dismissal when the language-key write fails', () => {
    const values = new Map();
    withStorage({ getItem: key => values.get(key) ?? null, setItem: (key, value) => {
        if (key === 'language') throw new Error('blocked');
        values.set(key, value);
    } }, () => {
        assert.doesNotThrow(() => saveLanguagePreference('en'));
        assert.equal(effectiveLanguagePreference(), 'en');
        assert.equal(initialLanguageChoice(null, german, codes, { record: readLanguageChoice() }).prompt, false);
    });
});

test('blocked storage and malformed acknowledgements never block language selection', () => {
    withStorage({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } }, () => {
        assert.equal(readLanguageChoice(), null);
        assert.equal(effectiveLanguagePreference(), null);
        assert.doesNotThrow(() => saveLanguagePreference('it-it'));
    });
    for (const value of ['{bad', '{}', 'null', '{"mode":"fixed","locale":"en"}']) {
        withStorage({ getItem: () => value }, () => assert.equal(readLanguageChoice(), null));
    }
});
