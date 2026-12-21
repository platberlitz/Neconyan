import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
    NANOBANANA_MODEL_OPTIONS,
    NANOBANANA_CUSTOM_MODEL_VALUE,
    NANOBANANA_DEFAULT_MODEL,
    encodeNanobananaModelPath,
    getNanobananaAspectRatio,
    getNanobananaImageSize,
    isValidNanobananaModel,
    normalizeNanobananaModel,
} from '../public/scripts/extensions/quick-image-gen/lib/nanobanana-settings.js';
import { getNanobananaApiUrl } from '../public/scripts/extensions/quick-image-gen/lib/provider-adapters.js';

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

test('manual Nanobanana model names are normalized, validated and path-encoded for proxies', () => {
    assert.equal(NANOBANANA_DEFAULT_MODEL, 'gemini-3-pro-image');
    assert.equal(NANOBANANA_CUSTOM_MODEL_VALUE, 'custom');
    assert.equal(normalizeNanobananaModel('  proxy/gemini-custom  '), 'proxy/gemini-custom');
    assert.equal(normalizeNanobananaModel(''), 'gemini-3-pro-image');
    assert.equal(isValidNanobananaModel('proxy/gemini-custom'), true);
    for (const invalid of ['', '   ', 'bad model', 'bad?model', 'bad#model', 'bad\\model', 'x'.repeat(257)]) {
        assert.equal(isValidNanobananaModel(invalid), false, invalid);
    }
    assert.equal(encodeNanobananaModelPath('proxy/gemini-custom'), 'proxy/gemini-custom');
    assert.equal(encodeNanobananaModelPath('team/proxy/gemini custom'), 'team/proxy/gemini%20custom');
    assert.equal(
        getNanobananaApiUrl('', 'proxy/custom-model'),
        'https://generativelanguage.googleapis.com/v1beta/models/proxy/custom-model:generateContent',
    );
    assert.equal(
        getNanobananaApiUrl('https://proxy.example.com/', 'proxy/custom-model'),
        'https://proxy.example.com/v1beta/models/proxy/custom-model:generateContent',
    );
    assert.equal(
        getNanobananaApiUrl('https://proxy.example.com/v1beta', 'proxy/custom-model'),
        'https://proxy.example.com/v1beta/models/proxy/custom-model:generateContent',
    );
});

test('Nanobanana replaces a proxy base version and preserves the model prefix', () => {
    const model = 'smol-google/gemini-nano-banana-3';
    for (const suffix of ['/v1', '/v1/', '/v1beta', '']) {
        assert.equal(
            getNanobananaApiUrl(`https://proxy.example.com/cli${suffix}?key=old&region=eu`, model),
            `https://proxy.example.com/cli/v1beta/models/${model}:generateContent?region=eu`,
        );
    }
    const chat = 'https://proxy.example.com/cli/v1/chat/completions';
    assert.equal(getNanobananaApiUrl(chat, model), chat);
});

test('Quick Image Gen offers a custom Nanobanana model field beside the presets', () => {
    assert.ok(quickImageGenSource.includes('value="${NANOBANANA_CUSTOM_MODEL_VALUE}"'));
    assert.ok(quickImageGenSource.includes('id="qig-nanobanana-custom-model-wrap"'));
    assert.ok(quickImageGenSource.includes('id="qig-nanobanana-custom-model"'));
    assert.ok(quickImageGenSource.includes('syncNanobananaModelControls'));
    assert.equal(englishCatalogue['Custom model name'], 'Custom model name');
    assert.equal(
        englishCatalogue['Use the model name your reverse proxy expects. Leave blank for Nano Banana Pro.'],
        'Use the model name your reverse proxy expects. Leave blank for Nano Banana Pro.',
    );
});
