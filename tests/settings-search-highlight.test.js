import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');

const tailwind = readSource('public', 'css', 'st-tailwind.css');
const slateFlat = readSource('public', 'css', 'shell-styles', 'slate-flat.css');
const searchSource = readSource('public', 'scripts', 'setting-search.js');
const recoverySource = readSource('public', 'scripts', 'roleplay-recovery-ui.js');

function highlightedRules() {
    return [...tailwind.matchAll(/([^{}]*\.highlighted\b[^{}]*)\{([^}]*)\}/g)]
        .filter(match => !match[1].includes('highlighted-drawer'))
        .map(match => ({ selector: match[1].trim(), body: match[2] }));
}

describe('settings search highlight', () => {
    test('uses theme tokens instead of fixed yellow and black', () => {
        const rules = highlightedRules();
        expect(rules.length).toBeGreaterThanOrEqual(3);
        const text = rules.map(rule => rule.body).join('\n');
        expect(text).toContain('--neco-ginger');
        expect(text).toContain('--neco-ink');
        expect(text).not.toMatch(/color:\s*black/);
        expect(text).not.toMatch(/background-color:\s*var\(--color-warning,\s*yellow\)/);
    });

    test('text is tinted and buttons only get a ring, so their own fill and label stay readable', () => {
        const rules = highlightedRules();
        const textRule = rules.find(rule => rule.selector.includes(':not(button'));
        const buttonRule = rules.find(rule => rule.selector.startsWith(':is(button'));
        expect(textRule?.body).toMatch(/background-color:\s*color-mix/);
        expect(textRule?.body).toMatch(/opacity:\s*1/);
        expect(buttonRule?.body).toMatch(/outline:\s*2px solid/);
        expect(buttonRule?.body).not.toMatch(/background|(^|[^-])color:/);
    });

    test('a match inside a button highlights the button itself', () => {
        expect(searchSource).toMatch(/parent\.closest\(BUTTON_SELECTOR\) \?\? parent/);
        for (const selector of ['.menu_button', '.menu_button_icon', 'button']) {
            expect(searchSource).toContain(selector);
        }
    });
});

describe('recovery card buttons', () => {
    test('repair and reload are primary and the check button is secondary', () => {
        expect(recoverySource).toContain('element.className = primary ? \'menu_button menu_button_primary\' : \'menu_button\'');
        expect(recoverySource).toContain('const check = button(\'Check transferred data\');');
        expect(recoverySource).toContain('const repair = button(\'Back up and repair\', true);');
        expect(recoverySource).toContain('const reload = button(\'Reload repaired account\', true);');
    });
});

describe('slate-flat secondary buttons', () => {
    test('give settings cards buttons a visible face against the raised card', () => {
        const match = slateFlat.match(/\.sb-admin-card\) :is\(\.menu_button[^{]*\{([^}]*)\}/);
        expect(match).not.toBeNull();
        expect(match[1]).toMatch(/background:\s*color-mix\(in srgb, var\(--neco-ink\)/);
        expect(match[1]).toMatch(/box-shadow:\s*inset 0 0 0 1px/);
        expect(slateFlat.slice(slateFlat.indexOf('.sb-admin-card) :is(.menu_button'))).toContain(':not(.neconyan-cat-control, .menu_button_primary');
    });
});
