import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
    NANOBANANA_MODEL_OPTIONS,
    getNanobananaAspectRatio,
    getNanobananaImageSize,
} from '../public/scripts/extensions/quick-image-gen/lib/nanobanana-settings.js';

const quickImageGenSource = fs.readFileSync(new URL('../public/scripts/extensions/quick-image-gen/index.js', import.meta.url), 'utf8');
const englishCatalogue = JSON.parse(fs.readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
const MODEL_HINT = 'Nano Banana 3 is the newest model and needs a paid Gemini API key. Pro suits the built-in director, and Flash is better for quick drafts.';

test('Nanobanana model list offers Nano Banana 3 first as the newest model', () => {
    assert.deepEqual(NANOBANANA_MODEL_OPTIONS.map(option => option.id), [
        'gemini-nano-banana-3',
        'gemini-3-pro-image',
        'gemini-3.1-flash-image',
        'gemini-2.5-flash-image',
        'gemini-2.0-flash-exp',
    ]);
    assert.equal(NANOBANANA_MODEL_OPTIONS[0].name, 'Nano Banana 3 (newest)');
    assert.equal(NANOBANANA_MODEL_OPTIONS.filter(option => /newest/i.test(option.name)).length, 1);
    assert.ok(Object.isFrozen(NANOBANANA_MODEL_OPTIONS));
    assert.ok(NANOBANANA_MODEL_OPTIONS.every(option => Object.isFrozen(option)));
});

test('Quick Image Gen uses the shared model list and keeps Nano Banana Pro as the saved default', () => {
    assert.match(quickImageGenSource, /import \{[^}]*\bNANOBANANA_MODEL_OPTIONS\b[^}]*\} from ["']\.\/lib\/nanobanana-settings\.js["']/);
    assert.doesNotMatch(quickImageGenSource, /const NANOBANANA_MODEL_OPTIONS\s*=/);
    const defaults = quickImageGenSource.match(/nanobananaModel: "([^"]+)"/g) || [];
    assert.ok(defaults.length > 0);
    assert.ok(defaults.every(entry => entry === 'nanobananaModel: "gemini-3-pro-image"'));
});

test('Nanobanana model hint names Nano Banana 3 and is in the English catalogue', () => {
    assert.ok(quickImageGenSource.includes(`<small>${MODEL_HINT}</small>`));
    assert.equal(englishCatalogue[MODEL_HINT], MODEL_HINT);
});

test('Nano Banana 3 asks for 1K to 8K image sizes and never 512', () => {
    const size = (width, height, nanobananaModel = 'gemini-nano-banana-3') => getNanobananaImageSize({ nanobananaModel, width, height });
    assert.equal(size(512, 512), '1K');
    assert.equal(size(1024, 1024), '1K');
    assert.equal(size(2048, 1152), '2K');
    assert.equal(size(4096, 2304), '4K');
    assert.equal(size(8192, 4608), '8K');
    assert.equal(size(8192, 4608, 'gemini-3-pro-image'), '4K');
    assert.equal(size(512, 512, 'gemini-3.1-flash-image'), '512');
    assert.equal(size(1024, 1024, 'gemini-2.5-flash-image'), null);
});

test('Nano Banana 3 can use the extended aspect ratios', () => {
    const ratio = (width, height, nanobananaModel) => getNanobananaAspectRatio({ nanobananaModel, width, height });
    assert.equal(ratio(2048, 512, 'gemini-nano-banana-3'), '4:1');
    assert.equal(ratio(512, 4096, 'gemini-nano-banana-3'), '1:8');
    assert.equal(ratio(2048, 512, 'gemini-3.1-flash-image'), '4:1');
    assert.equal(ratio(2048, 512, 'gemini-3-pro-image'), '21:9');
});
