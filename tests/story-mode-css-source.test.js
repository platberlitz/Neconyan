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
