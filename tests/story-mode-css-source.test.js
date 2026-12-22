import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const EXTENSION = '../public/scripts/extensions/third-party/Neconyan-Story-Mode';
const read = file => readFileSync(new URL(`${EXTENSION}/${file}`, import.meta.url), 'utf8');
const SHEETS = ['style.css', 'workshop.css'];
const withoutComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('Story Mode sheets take every colour from the app tokens', () => {
    test.each(SHEETS)('%s has no hex colour', file => {
        expect(withoutComments(read(file)).match(/#[0-9a-f]{3,8}\b(?![-\w])/gi) ?? []).toEqual([]);
    });

    test.each(SHEETS)('%s has no literal rgb or rgba colour', file => {
        expect(withoutComments(read(file)).match(/\brgba?\(\s*\d/gi) ?? []).toEqual([]);
    });

    test.each(SHEETS)('%s has no // comment', file => {
        expect(withoutComments(read(file)).match(/(^|[^:])\/\/.*$/gm) ?? []).toEqual([]);
    });
});

describe('Story Mode labels and motion', () => {
    test.each(SHEETS)('%s sets no upper-case, letter-spaced labels', file => {
        expect(read(file)).not.toMatch(/text-transform:\s*uppercase/);
    });

    test.each(SHEETS)('%s eases motion out only', file => {
        expect(read(file).match(/\b\d*\.?\d+m?s\s+ease(?:-in-out|-in)?\b(?!-)/g) ?? []).toEqual([]);
    });

    test.each(SHEETS)('%s gives every vh height a dvh line after it', file => {
        const lines = read(file).split('\n');
        const missing = lines
            .map((line, index) => ({ line: line.trim(), next: lines[index + 1] ?? '', index }))
            .filter(({ line, next }) => /\d+vh\b/.test(line) && !/\d+dvh\b/.test(next))
            .map(({ line, index }) => `${index + 1}: ${line}`);
        expect(missing).toEqual([]);
    });
});

describe('Meownuscript text keeps its contrast', () => {
    const css = withoutComments(read('style.css'));

    test('the word count is not faded with the other small elements', () => {
        const rule = css.match(/:is\(#sbstory-studio-header, #sbstory-bar\) \.sbstory-words \{([^}]*)\}/)?.[1];
        expect(rule).toMatch(/opacity: 1;/);
    });

    test('the writing box keeps the paper fill its inks are made for in Windows 98 and Windows Aero only', () => {
        const rules = [...css.matchAll(/([^{}]*#sheld :is\(#form_sheld, #send_form\)) \{\s*--neco-surface: var\(--sbst-chrome\);\s*\}/g)].map(match => match[1].trim());
        expect(rules).toEqual([':root:is([data-sb-theme=\'windows-98\'], [data-sb-theme=\'windows-aero\']) body.sbstory.sbstory-studio #sheld :is(#form_sheld, #send_form)']);
    });

    test('Windows 98 gives the start page its full ink for muted text', () => {
        const windows98 = withoutComments(readFileSync(new URL('../public/css/shell-styles/windows-98.css', import.meta.url), 'utf8'));
        // On its own line: inside the :is() its id would also make the prompt option selectors stronger.
        expect(windows98).toMatch(/\.text_muted\),\s*:root\[data-sb-theme='windows-98'\] body\.neconyan:not\(\.sbterm\) #sbstory-start-panel \{\s*--neco-muted: color-mix\(in srgb, var\(--neco-ink\) 100%, var\(--w98-face\)\);/);
    });
});
