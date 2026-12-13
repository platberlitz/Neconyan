import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { splitWorldInfoKeywords, tokenizeWorldInfoKeywords } from '../public/scripts/world-info-keywords.js';

const worldInfoSource = readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');

function functionSource(name) {
    const match = worldInfoSource.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'));
    if (!match) {
        throw new Error(`Missing function ${name}`);
    }
    return match[1];
}

function runTokenize(term) {
    const tokens = [];
    const result = tokenizeWorldInfoKeywords(term, token => {
        tokens.push(token);
    });
    return { tokens, term: result.term };
}

describe('splitWorldInfoKeywords', () => {
    describe('adjacent regexes and post-split scanning (Fault 1)', () => {
        test.each([
            ['/a,b/g,/c,d/g', ['/a,b/g', '/c,d/g']],
            ['/a,b/g, /c,d/g', ['/a,b/g', '/c,d/g']],
            ['  /a,b/g  ,  /c,d/g  ', ['/a,b/g', '/c,d/g']],
            ['/fog{1,3}/,/a,b/gi,/c\\/d\\/e/g', ['/fog{1,3}/', '/a,b/gi', '/c\\/d\\/e/g']],
            ['/fog{1,3}/,/a,b/gi,/c/d/e/g', ['/fog{1,3}/', '/a,b/gi', '/c/d/e/g']],
            ['a,,b', ['a', 'b']],
            [',,', []],
            [', a, , b, ', ['a', 'b']],
        ])('splits %j into %j', (input, expected) => {
            expect(splitWorldInfoKeywords(input)).toEqual(expected);
        });
    });

    describe('mid-word slashes, URLs, and non-standalone regexes (Fault 2)', () => {
        test.each([
            ['and/or, x, y', ['and/or', 'x', 'y']],
            ['km/h, speed, fast', ['km/h', 'speed', 'fast']],
            ['x/y, /a,b/g', ['x/y', '/a,b/g']],
            ['https://a.com, b', ['https://a.com', 'b']],
            ['https://a.com/x/y, b', ['https://a.com/x/y', 'b']],
            ['http:/a, b', ['http:/a', 'b']],
            ['not a regex /a,b/g, next', ['not a regex /a', 'b/g', 'next']],
            ['[/,]', ['[/', ']']],
        ])('splits %j into %j', (input, expected) => {
            expect(splitWorldInfoKeywords(input)).toEqual(expected);
        });
    });

    describe('escapes, character classes, quantifiers, and flags', () => {
        test.each([
            ['/a\\/,b/i, c', ['/a\\/,b/i', 'c']],
            ['/a\\\\/i, c', ['/a\\\\/i', 'c']],
            ['/a\\\\\\/,b/i, c', ['/a\\\\\\/,b/i', 'c']],
            ['/a\\\\/g,/b,c/i', ['/a\\\\/g', '/b,c/i']],
            ['/a\\/i, c', ['/a\\/i', 'c']],
            ['/a\\\\\\\\/i, c', ['/a\\\\\\\\/i', 'c']],
            ['/[a,b]/, c', ['/[a,b]/', 'c']],
            ['/[\\/,]/, c', ['/[\\/,]/', 'c']],
            ['/[/,]/, c', ['/[/', ']/', 'c']],
            ['/[a/b]/i, c', ['/[a/b]/i', 'c']],
            ['/[a/b,c]/i, d', ['/[a/b', 'c]/i', 'd']],
            ['/fog{1,3}/', ['/fog{1,3}/']],
            ['/fog{1,3}/, mist', ['/fog{1,3}/', 'mist']],
            ['/a,b/gimsuy, c', ['/a,b/gimsuy', 'c']],
            ['/a,b/v, c', ['/a', 'b/v', 'c']],
            ['/a,b/invalid, c', ['/a', 'b/invalid', 'c']],
            ['/a,b/invalid', ['/a', 'b/invalid']],
            ['/[unclosed/g, next', ['/[unclosed/g', 'next']],
            ['/[unclosed,a/g, next', ['/[unclosed', 'a/g', 'next']],
            ['/a,b/g extra, /c,d/g', ['/a', 'b/g extra', '/c,d/g']],
        ])('splits %j into %j', (input, expected) => {
            expect(splitWorldInfoKeywords(input)).toEqual(expected);
        });
    });

    describe('unclosed leading slashes, invalid fallbacks, and empty/nullish inputs', () => {
        test.each([
            ['/notregex, b', ['/notregex', 'b']],
            ['/notregex, b, c', ['/notregex', 'b', 'c']],
            ['/notregex, /a,b/g', ['/notregex', '/a,b/g']],
            ['/me, /foo', ['/me', '/foo']],
            ['/me, /gm', ['/me, /gm']],
            ['/a,,b/bad, c', ['/a', 'b/bad', 'c']],
            ['//, b', ['//', 'b']],
            ['', []],
            ['   ', []],
            [null, []],
            [undefined, []],
        ])('splits %j into %j', (input, expected) => {
            expect(splitWorldInfoKeywords(input)).toEqual(expected);
        });
    });
});

describe('tokenizeWorldInfoKeywords', () => {
    test.each([
        ['/a,b', [], '/a,b'],
        ['/a,b,', [], '/a,b,'],
        ['/notregex, b', [], '/notregex, b'],
        ['/a\\/i, c', [], '/a\\/i, c'],
        ['/a,b/g,', ['/a,b/g'], ''],
        ['/a,b/g,/c,d/g', ['/a,b/g'], '/c,d/g'],
        ['/a,b/g,/c,d/g,', ['/a,b/g', '/c,d/g'], ''],
        ['and/or,', ['and/or'], ''],
        [',', [], ''],
        [',,', [], ''],
        ['   ,', [], ''],
        ['   ', [], '   '],
        ['/a,,b/bad,', ['/a', 'b/bad'], ''],
        ['/notregex, /a,b/g,', ['/notregex', '/a,b/g'], ''],
    ])('tokenizes %j to tokens %j with remainder %j', (input, expectedTokens, expectedTerm) => {
        expect(runTokenize(input)).toEqual({
            tokens: expectedTokens,
            term: expectedTerm,
        });
    });
});

describe('public/scripts/world-info.js wiring', () => {
    function createWiredContext() {
        const context = vm.createContext({
            splitWorldInfoKeywords,
            tokenizeWorldInfoKeywords,
            getSelect2OptionId: text => `id:${text}`,
        });
        vm.runInContext(functionSource('splitKeywordsAndRegexes'), context);
        vm.runInContext(functionSource('customTokenizer'), context);
        return context;
    }

    test('imports keyword helpers and preserves existing export surface', () => {
        expect(worldInfoSource).toContain('import { splitWorldInfoKeywords, tokenizeWorldInfoKeywords } from \'./world-info-keywords.js\';');
        expect(worldInfoSource).toMatch(/^export function splitKeywordsAndRegexes\(input\)/m);
        expect(worldInfoSource).not.toMatch(/\bexport\b[^;\n]*\b(?:splitWorldInfoKeywords|tokenizeWorldInfoKeywords)\b/);
    });

    test('delegates splitKeywordsAndRegexes to splitWorldInfoKeywords', () => {
        const context = createWiredContext();
        expect(context.splitKeywordsAndRegexes('/a,b/g,/c,d/g')).toEqual(['/a,b/g', '/c,d/g']);
        expect(context.splitKeywordsAndRegexes('and/or, x, y')).toEqual(['and/or', 'x', 'y']);
    });

    test('delegates customTokenizer to tokenizeWorldInfoKeywords with Select2 callback items', () => {
        const context = createWiredContext();
        const callback = jest.fn();

        expect(context.customTokenizer({ term: '/a,b/g,/c,d/g,' }, {}, callback)).toEqual({ term: '' });
        expect(callback.mock.calls).toEqual([
            [{ id: 'id:/a,b/g', text: '/a,b/g' }],
            [{ id: 'id:/c,d/g', text: '/c,d/g' }],
        ]);

        callback.mockClear();
        expect(context.customTokenizer({ term: '/notregex, b' }, {}, callback)).toEqual({ term: '/notregex, b' });
        expect(callback).not.toHaveBeenCalled();
    });
});
