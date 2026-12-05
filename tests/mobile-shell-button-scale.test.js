import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssSource = readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-tabs.css'), 'utf8');
const jsSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'neconyan-tabs.js'), 'utf8');

describe('mobile shell button scale', () => {
    test('defines mobile toggle scale variables in :root and drops dead non-neconyan vertical rail rules', () => {
        expect(cssSource).toContain('--sb-mobile-toggle-min-size:');
        expect(cssSource).toContain('--sb-mobile-toggle-size:');
        expect(cssSource).toContain('--sb-home-toggle-min-width:');
        expect(cssSource).not.toContain('body:not(.neconyan)');
        expect(cssSource).not.toContain('--sb-mobile-rail-wrapper-width:');
    });

    test('toggle label mentions Model and Settings for vertical layout', () => {
        expect(jsSource).toContain('Show Model and Settings shortcuts in each side rail');
    });
});
