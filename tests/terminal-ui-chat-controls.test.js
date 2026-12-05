import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const styleSource = read('../public/scripts/extensions/third-party/Neconyan-Terminal-UI/style.css');

// Every style rule of the sheet with the media query, if any, that wraps it.
function styleRules(source) {
    const found = [];
    const stack = [];
    let buffer = '';
    for (const char of source.replace(/\/\*[\s\S]*?\*\//g, '')) {
        if (char === '{') {
            stack.push(buffer.trim());
            buffer = '';
        } else if (char === '}') {
            const prelude = stack.pop();
            if (prelude && !prelude.startsWith('@')) {
                const media = stack.filter(level => level.startsWith('@media')).pop();
                found.push({ media: media ? media.replace('@media ', '') : '', selector: prelude, declarations: buffer.trim() });
            }
            buffer = '';
        } else {
            buffer += char;
        }
    }
    return found;
}

const rules = styleRules(styleSource);

describe('Termeownal UI chat control sizes', () => {
    test('only icon-only message controls take the touch size', () => {
        // The host draws labelled action icons (More, Edit, Delete, Copy and the More menu) from
        // --sb-message-icon-size, so raising it for them wrapped Copy onto a second phone row.
        const iconRules = rules.filter(rule => /--sb-message-icon-size\s*:/.test(rule.declarations));
        expect(iconRules.length).toBeGreaterThan(0);
        for (const rule of iconRules) {
            expect(rule.selector).toMatch(/^body\.sbterm #chat /);
            expect(rule.selector).toContain(':not(.neconyan-labelled-control)');
        }
    });

    test('the bottom chat bar takes its control sizes from the host', () => {
        const sizing = /--sb-bottom-chat-mobile-(button-size|select-height|persona-size)\s*:/;
        expect(rules.filter(rule => sizing.test(rule.declarations))).toEqual([]);
    });

    test('the phone bar keeps the inline padding of the host cat panel', () => {
        const padding = rules.filter(rule => rule.selector === 'body.neconyan.sbterm #sb-bottom-chat-bar' && /padding-inline\s*:\s*3px/.test(rule.declarations));
        expect(padding.map(rule => rule.media)).toEqual(['screen and (max-width: 768px)']);
    });

    test('the active Settings tab is styled from the attribute the tab row sets', () => {
        const settingsSource = read('../public/scripts/neconyan-settings-tabs.js');
        expect(settingsSource).toContain('button.setAttribute(\'aria-current\', \'page\')');
        const tabSelectors = rules
            .flatMap(rule => rule.selector.split(/,\s*\n/))
            .map(selector => selector.trim())
            .filter(selector => selector.includes('.sb-settings-tab-btn'));
        expect(tabSelectors.some(selector => selector.includes('[aria-current=\'page\']'))).toBe(true);
        expect(tabSelectors.filter(selector => selector.includes('aria-selected'))).toEqual([]);
    });
});
