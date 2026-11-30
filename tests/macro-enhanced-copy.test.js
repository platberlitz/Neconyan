import { describe, expect, test } from '@jest/globals';
import { parse } from 'acorn';
import estraverse from 'estraverse';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../public/scripts/extensions/third-party/MacroEnhanced', import.meta.url));

function filesUnder(directory, extension) {
    const found = [];
    for (const entry of readdirSync(directory)) {
        const full = path.join(directory, entry);
        if (statSync(full).isDirectory()) {
            found.push(...filesUnder(full, extension));
        } else if (full.endsWith(extension)) {
            found.push(full);
        }
    }
    return found;
}

const ABBREVIATIONS = /(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|St|no|approx|cf)$/i;

// A scoped translate call displays its first argument when neither dictionary has a translation.
// The fallbackKey strings (including either choice of a conditional) only identify old dictionary entries.
function fallbackKeyPositions(source) {
    const positions = new Set();
    if (!source.includes('fallbackKey')) return positions;
    const ast = parse(source, { sourceType: 'module', ecmaVersion: 'latest', locations: true });
    estraverse.traverse(ast, {
        fallback: 'iteration',
        enter(node) {
            if (node.type !== 'CallExpression' || node.callee.name !== 'translate') return;
            const [, key, options] = node.arguments;
            if (typeof key?.value !== 'string' || !key.value.startsWith('scoped.') || options?.type !== 'ObjectExpression') return;
            for (const property of options.properties) {
                if (property.computed || property.key?.name !== 'fallbackKey') continue;
                const value = property.value;
                const choices = value.type === 'ConditionalExpression' ? [value.consequent, value.alternate] : [value];
                for (const choice of choices) {
                    if (typeof choice.value !== 'string') continue;
                    positions.add(`${choice.loc.start.line}:${choice.loc.start.column}`);
                }
            }
        },
    });
    return positions;
}

function stringLiterals(line, lineNumber, fallbackKeys) {
    const values = [];
    const pattern = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`/g;
    for (const match of line.matchAll(pattern)) {
        if (fallbackKeys.has(`${lineNumber}:${match.index}`)) continue;
        values.push(match[1] ?? match[2] ?? match[3] ?? '');
    }
    return values;
}

function copyProblems(source, relative) {
    const problems = [];
    const fallbackKeys = fallbackKeyPositions(source);
    const lines = source.split(/\r?\n/);
    lines.forEach((line, index) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
            return;
        }
        if (/[\u2013\u2014]/.test(line)) {
            problems.push(`${relative}:${index + 1}: em or en dash`);
        }
        if (/\bflavor\b/i.test(line)) {
            problems.push(`${relative}:${index + 1}: American spelling`);
        }
        for (const value of stringLiterals(line, index + 1, fallbackKeys)) {
            for (const match of value.matchAll(/(^|[^A-Za-z])\.\s+[a-z][a-z']*/g)) {
                const before = value.slice(Math.max(0, match.index - 6), match.index + 1);
                if (ABBREVIATIONS.test(before)) {
                    continue;
                }
                problems.push(`${relative}:${index + 1}: lower-case sentence after a full stop in "${value}"`);
            }
        }
    });
    return problems;
}

describe('Macro Enhanced user-facing copy and CSS hygiene', () => {
    test('only literal fallback identifiers are exempt from the sentence check', () => {
        const damaged = 'Lorebook(s) still loading: ${0}. try again.';
        const source = [
            `translate('Current copy.', 'scoped.test.copy', { fallbackKey: compatible ? '${damaged}' : undefined });`,
            `translate('${damaged}', 'scoped.test.copy', { fallbackKey: '${damaged}' });`,
            `translate('Current copy.', 'scoped.test.copy', { fallbackKey: notify('${damaged}') ? '${damaged}' : undefined });`,
            `function caption() { return '${damaged}'; }`,
            `notify({ fallbackKey: '${damaged}' });`,
        ].join('\n');
        expect(copyProblems(source, 'fixture.js')).toEqual([2, 3, 4, 5].map(line =>
            `fixture.js:${line}: lower-case sentence after a full stop in "${damaged}"`));
    });

    test('no em or en dashes, American flavour, or damaged sentence starts', () => {
        const problems = filesUnder(ROOT, '.js').flatMap(file => copyProblems(readFileSync(file, 'utf8'), path.relative(ROOT, file)));
        expect(problems).toEqual([]);
    });

    test('the stylesheet uses theme colours, no hex, no // comments and no dimmed text', () => {
        const css = readFileSync(path.join(ROOT, 'style.css'), 'utf8');
        expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
        expect(css).not.toMatch(/(^|[^:])\/\//m);
        expect(css).not.toMatch(/\bopacity\s*:/);
        expect(css).not.toMatch(/font-size\s*:[^;]*\bvw\b/);
    });

    test('no source file carries a raw NUL byte', () => {
        for (const file of filesUnder(ROOT, '.js')) {
            expect(readFileSync(file, 'utf8').includes('\u0000')).toBe(false);
        }
    });
});
