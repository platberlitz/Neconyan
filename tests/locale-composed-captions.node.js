import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatInterfaceCount } from '../public/scripts/localization-format.js';

const root = new URL('../public/locales/', import.meta.url);
const readJson = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

test('every language can place the count in the lorebook import summary', () => {
    const languages = readJson('lang.json').map(locale => locale.lang).filter(lang => lang !== 'en');
    const problems = [];
    for (const lang of languages) {
        const supplement = readJson(`neconyan/${lang}.json`);
        for (const key of ['${0} imported', '${0} overwrote existing', '${0} skipped']) {
            const value = supplement[key];
            // Exactly one count, and a word of its own: an untranslated value would show English.
            if (typeof value !== 'string' || value === key || value.split('${0}').length !== 2 || !value.replace('${0}', '').trim()) problems.push(`${lang}: ${key}`);
        }
    }
    assert.deepEqual(problems, []);
});

test('the heading of the tag import window reads as one line around the character name', () => {
    const problems = [];
    for (const lang of readJson('lang.json').map(locale => locale.lang).filter(lang => lang !== 'en')) {
        const words = { ...readJson(`${lang}.json`), ...readJson(`neconyan/${lang}.json`) };
        const [before, after] = [words['Import Tags For _begin'], words['Import Tags For _end']];
        const heading = `${before}Seraphina${after}`;
        // The name stands apart from the words before it. Chinese needs no space, and Arabic joins its last letter to the name on purpose.
        if (/_begin|_end|undefined/.test(heading) || (!lang.startsWith('zh') && !/[\sـ]$/u.test(before))) problems.push(`${lang}: ${heading}`);
    }
    assert.deepEqual(problems, []);
});

test('the counts of open macros and of updated agents are whole sentences in English', () => {
    const say = (sense, count) => formatInterfaceCount(sense, count, { getCurrentLocale: () => 'en', translate: text => text });
    assert.equal(say('macro_nested', 1), '(1 level further out)');
    assert.equal(say('macro_nested', 2), '(2 levels further out)');
    assert.equal(say('macro_scope_nested', 1), 'This scope is 1 level further out than the innermost open one.');
    assert.equal(say('macro_scope_nested', 2), 'This scope is 2 levels further out than the innermost open one.');
    assert.equal(say('ica_updated_rewriting', 1), '1 agent that rewrites messages now also runs for impersonations');
    assert.equal(say('ica_updated_rewriting', 2), '2 agents that rewrite messages now also run for impersonations');
    assert.equal(say('ica_updated_rewrite_limit', 1), '1 agent moved to the new 8192-token limit for rewritten messages');
    assert.equal(say('ica_updated_rewrite_limit', 2), '2 agents moved to the new 8192-token limit for rewritten messages');
});

test('the counts of unclear Mewmory details are whole sentences in English', () => {
    const say = (sense, ...values) => formatInterfaceCount(sense, ...values, { getCurrentLocale: () => 'en', translate: text => text });
    assert.equal(say('mewmory_details_aside', 1), '1 unclear detail set aside');
    assert.equal(say('mewmory_details_aside', 2), '2 unclear details set aside');
    assert.equal(say('mewmory_details_review', 1), '1 unclear detail set aside.');
    assert.equal(say('mewmory_details_review', 2), '2 unclear details set aside.');
});
