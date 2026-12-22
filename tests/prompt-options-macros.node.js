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
