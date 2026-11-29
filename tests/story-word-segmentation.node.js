import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManuscript, countWords } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';

test('manuscript segmentation uses word boundaries for the selected language only', () => {
    for (const [locale, sentence, one] of [
        ['zh-cn', '我喜欢猫', '猫'], ['zh-tw', '我喜歡貓', '貓'],
        ['ja-jp', '猫が好き', '猫'], ['th-th', 'ฉันชอบแมว', 'แมว'],
    ]) {
        const text = buildManuscript([{ mes: sentence }, { mes: 'Hidden words', is_system: true }]);
        assert.equal(text, sentence);
        assert.equal(countWords(text, locale), 3);
        assert.equal(countWords(one, locale), 1);
        assert.equal(countWords(sentence + '。 42 cat', locale), 5);
        assert.equal(countWords('   … !', locale), 0);
    }
    assert.equal(countWords('can\'t re-enter! * --', 'en'), 2);
});

test('missing or silently substituted segmentation falls back to whitespace counting', async t => {
    const url = '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';
    const original = Intl.Segmenter;
    t.after(() => { Intl.Segmenter = original; });
    for (const [index, impl] of [
        undefined,
        class { static supportedLocalesOf() { return []; } },
        class { static supportedLocalesOf() { throw Error('Unavailable'); } },
        class {
            static supportedLocalesOf() { return ['ja-JP']; }
            resolvedOptions() { return { locale: 'en' }; }
            segment() { return [{ isWordLike: true }, { isWordLike: true }]; }
        },
    ].entries()) {
        Intl.Segmenter = impl;
        const fresh = await import(url + '?fallback=' + index);
        assert.equal(fresh.countWords('猫が好き !', 'ja-jp'), 1);
    }
    let constructions = 0;
    Intl.Segmenter = class extends original {
        constructor(...args) { super(...args); constructions++; }
    };
    const fresh = await import(url + '?cache');
    for (const locale of ['ja-jp', 'ja-jp', 'zh-cn', 'ja-jp']) fresh.countWords('猫', locale);
    assert.equal(constructions, 2);
});
