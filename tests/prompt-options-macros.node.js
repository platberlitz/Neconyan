import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMacroEnvironment } from '../src/macros/index.js';
import { compilePromptOptions } from '../public/scripts/prompt-options.js';

const sets = on => ({ sets: [{ id: 'genre1', name: 'Genre', pick: 'any', options: [
    { id: 'comedy', name: 'Comedy', text: '- Lean into comedy for {{char}}', on },
    { id: 'horror', name: 'Horror', text: '- Never sent', on: false },
] }] });
const compile = (template, on) => compilePromptOptions(template, sets(on)).content;
const evaluate = (text, legacy) => createMacroEnvironment({ names: { char: 'Miso' } }).evaluate(text, { legacy, strictCapabilities: true });

for (const legacy of [true, false]) {
    test(`only switched-on text reaches the model (${legacy ? 'old' : 'new'} evaluator)`, () => {
        for (const template of ['Base', '', 'A {{options}} B', '{{options::Genre}}', '{{setvar::rules::Rules:\n{{options}}}}[{{getvar::rules}}]']) {
            for (const on of [true, false]) {
                const value = evaluate(compile(template, on), legacy);
                assert.doesNotMatch(value, /nn-options|Never sent|\{\{options/, template);
                assert.equal(value.includes('Lean into comedy'), on, template);
            }
        }
        assert.equal(evaluate(compile('Base', false), legacy), 'Base');
        assert.match(evaluate(compile('Base', true), legacy), /^Base\n- Lean into comedy for /);
    });
}

const plainSets = on => ({ sets: [
    { id: 'genre1', name: 'Genre', pick: 'any', options: [
        { id: 'comedy', name: 'Comedy', text: 'Lean into comedy: warm, not cruel.', on },
        { id: 'romanc', name: 'Romance', text: 'Let feelings grow.\nSlowly.', on },
        { id: 'horror', name: 'Horror', text: 'Never sent', on: false },
    ] },
    { id: 'pacing', name: 'Pace', pick: 'one', options: [{ id: 'slow01', name: 'Slow', text: 'Keep it a slow burn.', on }] },
] });
const genre = 'Lean into comedy: warm, not cruel.\nLet feelings grow.\nSlowly.';
const pace = 'Keep it a slow burn.';
const nested = [
    ['{{setvar::rules::{{options}}}}', '{{getvar::rules}}', `${genre}\n${pace}`],
    ['{{setvar::rules::Rules:\n{{options::Genre}}\nend}}{{setvar::pace::{{options::Pace}}}}', '{{getvar::rules}}|{{getvar::pace}}', `Rules:\n${genre}\nend|${pace}`],
    ['{{setglobalvar::rules::{{options}}}}', '{{getglobalvar::rules}}', `${genre}\n${pace}`],
];

for (const legacy of [true, false]) {
    test(`option markers never break plain text inside a variable macro (${legacy ? 'old' : 'new'} evaluator)`, () => {
        for (const [template, read, expected] of nested) {
            const content = compilePromptOptions(template, plainSets(true)).content;
            assert.doesNotMatch(content, /\{\{set(?:global)?var::(?:(?!\}\})[\s\S])*nn-options/, template);
            assert.equal(evaluate(`${content}[${read}]`, legacy), `[${expected}]`, template);
        }
        const off = compilePromptOptions('{{setvar::rules::Rules: {{options}}}}', plainSets(false)).content;
        assert.equal(evaluate(`${off}[{{getvar::rules}}]`, legacy).replace(/\s+\]/, ']'), '[Rules:]');
    });
}
