import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { describe, expect, test } from '@jest/globals';

const root = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(root, '..', 'public', 'scripts', 'power-user.js'), 'utf8');

function slice(from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end + to.length);
}

function createRuntime(colour) {
    const painted = {};
    const log = [];
    let handler = null;
    const context = vm.createContext({
        power_user: { main_text_color: colour },
        document: { documentElement: { style: { getPropertyValue: name => painted[name] ?? '' } } },
        applyThemeColor: () => {
            log.push(`paint ${context.power_user.main_text_color}`);
            painted['--SmartThemeBodyColor'] = context.power_user.main_text_color;
        },
        saveSettingsDebounced: () => log.push('save'),
        $: () => ({
            attr: (name, value) => log.push(`picker ${value}`),
            on: (name, callback) => { handler = callback; },
        }),
    });
    vm.runInContext([
        slice('function applyThemeColorAndPicker(', '\n}\n'),
        slice('function isNewThemeColor(', '\n}\n'),
        slice('$(\'#main-text-color-picker\').on(', '\n    });'),
    ].join('\n'), context);
    const report = (rgba, hasColour = true) => handler({ currentTarget: { hasAttribute: () => hasColour }, detail: { rgba } });
    return { context, log, report };
}

describe('theme colour pickers', () => {
    test('ignore the black a picker reports before it has been given a colour', () => {
        const { context, log, report } = createRuntime('rgba(1, 2, 3, 1)');
        report('rgba(0, 0, 0, 1)', false);
        expect(log).toEqual([]);
        expect(context.power_user.main_text_color).toBe('rgba(1, 2, 3, 1)');
    });

    test('paint a loaded colour once, before the picker reports it back', () => {
        const { context, log, report } = createRuntime('rgba(1, 2, 3, 1)');
        context.applyThemeColorAndPicker('main_text_color', '#main-text-color-picker', 'main');
        report('rgba(1, 2, 3, 1)');
        expect(log).toEqual(['paint rgba(1, 2, 3, 1)', 'picker rgba(1, 2, 3, 1)', 'save']);
    });

    test('paint a colour someone picks straight away', () => {
        const { context, log, report } = createRuntime('rgba(1, 2, 3, 1)');
        context.applyThemeColorAndPicker('main_text_color', '#main-text-color-picker', 'main');
        log.length = 0;
        report('rgba(9, 8, 7, 1)');
        expect(log).toEqual(['paint rgba(9, 8, 7, 1)', 'save']);
    });

    test('every picker checks that it has a colour before it paints or saves', () => {
        const handlers = source.match(/\$\('#(?:[\w-]+-color-picker|sb-accent-(?:primary|secondary)-picker)'\)\.on\('change', [^\n]+\n[^\n]+/g);
        expect(handlers).toHaveLength(12);
        for (const handler of handlers) {
            expect(handler).toContain('if (!evt.currentTarget.hasAttribute(\'color\')) return;');
        }
    });
});
