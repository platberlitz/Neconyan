import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const { NANOBANANA_MAX_REFERENCE_IMAGES } = await import('../public/scripts/extensions/quick-image-gen/lib/nanobanana-settings.js');
const { prepareNanobananaPayload } = await import('../src/generation/quick-image-gen-nanobanana.js');

const source = fs.readFileSync(new URL('../public/scripts/extensions/quick-image-gen/index.js', import.meta.url), 'utf8');
const english = JSON.parse(fs.readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
const reference = 'data:image/png;base64,iVBORw0KGgo=';

function nanobananaSection() {
    const start = source.indexOf('<div id="qig-nanobanana-settings"');
    const end = source.indexOf('<div id="qig-nanobanana-refs"', start);
    assert.ok(start > 0 && end > start, 'Nanobanana settings markup is present');
    return source.slice(start, end);
}

test('Nanobanana allows the 14 reference images Google documents for Gemini image models', () => {
    assert.equal(NANOBANANA_MAX_REFERENCE_IMAGES, 14);
});

test('the Nanobanana reference hint names the same limit the code enforces', () => {
    const label = `Reference Images (up to ${NANOBANANA_MAX_REFERENCE_IMAGES})`;
    const section = nanobananaSection();
    assert.ok(section.includes(`<label>${label}</label>`), 'the hint shows the documented limit');
    assert.doesNotMatch(section, /up to 15/);
    assert.equal(english[label], label);
});

test('every browser Nanobanana cap reads the shared limit', () => {
    for (const cap of [
        'readValidatedReferenceFiles(e.target.files, s.nanobananaRefImages, NANOBANANA_MAX_REFERENCE_IMAGES)',
        's.nanobananaRefImages.length >= NANOBANANA_MAX_REFERENCE_IMAGES',
        'getNanoGptReferenceLimit(settings) : NANOBANANA_MAX_REFERENCE_IMAGES;',
        's.nanobananaRefImages?.length > NANOBANANA_MAX_REFERENCE_IMAGES)',
    ]) {
        assert.ok(source.includes(cap), `missing cap: ${cap}`);
    }
    assert.ok(!/nanobananaRefImages(?:, |\.length >= )15\b/.test(source), 'no Nanobanana cap is hard-coded to 15');
});

test('the server job rejects more Nanobanana references than Google accepts', async () => {
    const tooMany = Array.from({ length: NANOBANANA_MAX_REFERENCE_IMAGES + 1 }, () => reference);
    await assert.rejects(
        prepareNanobananaPayload({}, { settings: { nanobananaRefImages: tooMany } }),
        error => error.code === 'QIG_INVALID_INPUT' && error.message === 'Nanobanana accepts at most 14 saved reference images.',
    );
});

test('the server job reaches the saved references when the limit is met', async () => {
    const atLimit = Array.from({ length: NANOBANANA_MAX_REFERENCE_IMAGES }, () => reference);
    const reached = new Error('reached reference preparation');
    await assert.rejects(
        prepareNanobananaPayload({ directories: {}, job: { id: 'job' } }, {
            effectId: 'effect', settings: { nanobananaRefImages: atLimit }, fingerprint: 'f', prompt: 'p', negative: '',
            withAccount: () => { throw reached; },
        }),
        error => error === reached,
    );
});
