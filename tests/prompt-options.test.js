import { describe, expect, test } from '@jest/globals';
import {
    PROMPT_OPTIONS_FIELD,
    compilePromptOptions,
    countPromptOptions,
    createPromptOptionId,
    hasPromptOptions,
    normalisePromptOptions,
    promptOptionsTemplate,
    reconcilePromptOptions,
    renderPromptOptionsHtml,
    stripPromptOptionMarkers,
    togglePromptOption,
} from '../public/scripts/prompt-options.js';

const option = (id, name, on = false, text = `- ${name} text`) => ({ id, name, text, on });
const genre = (...on) => ({ id: 'genre1', name: 'Genre', pick: 'any', options: ['Comedy', 'Romance', 'Horror'].map((name, index) => option(`g${index}`, name, on.includes(name))) });
const pace = on => ({ id: 'pace01', name: 'Pace', pick: 'one', options: ['Slowburn', 'Fast'].map((name, index) => option(`p${index}`, name, name === on)) });
const field = (...sets) => ({ version: 1, sets });
const labels = { options: 'Options', fewer: 'Show fewer', more: count => `${count} more`, count: count => `${count} options` };
const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

describe('prompt options', () => {
    test('appends the switched-on text and restores the plain text when all are off', () => {
        const on = compilePromptOptions('Base', field(genre('Comedy', 'Horror'), pace('Fast')));
        expect(on.content).toBe('Base{{// nn-options}}\n- Comedy text\n- Horror text\n- Fast text{{// /nn-options}}');
        expect(on.options.auto).toBe(true);
        expect(on.content).not.toContain('Romance');
        expect(compilePromptOptions('Base', field(genre())).content).toBe('Base{{// nn-options}}{{// /nn-options}}');
        expect(compilePromptOptions('Base\n', field(genre('Comedy'))).content).toBe('Base\n{{// nn-options}}- Comedy text{{// /nn-options}}');
        expect(compilePromptOptions('', field(genre('Comedy'))).content).toBe('{{// nn-options}}- Comedy text{{// /nn-options}}');
    });

    test('puts the markers around the whole macro that holds a placeholder', () => {
        const template = '{{// Blurb}}{{trim}}\n{{setvar::custom::\n### Rules\n{{options}}\n}}\nEnd';
        const { content, options, errors } = compilePromptOptions(template, field(genre('Comedy')));
        expect(errors).toEqual([]);
        expect(content).toBe('{{// Blurb}}{{trim}}\n{{// nn-options}}{{setvar::custom::\n### Rules\n- Comedy text\n}}{{// /nn-options}}\nEnd');
        expect(options.frames).toEqual({ all: ['{{setvar::custom::\n### Rules\n', '\n}}'] });
        expect(options.auto).toBeUndefined();
        expect(promptOptionsTemplate(content, options)).toBe(template);
    });

    test.each([
        ['automatic', 'Base text'],
        ['automatic after a line break', 'Base text\n'],
        ['empty', ''],
        ['one placeholder', 'A\n{{options}}\nB'],
        ['a named set and the rest', '{{options::Genre}}\nmiddle\n{{options}}'],
        ['a named set and an automatic rest', 'A {{options::Pace}} B'],
        ['every set named', '{{options::Pace}} then {{options::Genre}}'],
        ['nested twice', '{{setvar::a::{{if x}}{{options::Genre}}{{/if}}}} {{options}}'],
        ['macro inside a macro', '{{setvar::a::{{getvar::{{options}}}}}}'],
        ['a scoped block', '{{if .x}}\n{{options}}\n{{/if}}'],
        ['a placeholder mentioned in a comment', '{{// uses {{options}} }}\n{{options}}'],
        ['a stray opener', 'braces {{ here {{setvar::a::{{options}}}}'],
    ])('the edited text survives a round trip: %s', (_name, template) => {
        for (const sets of [field(genre('Comedy', 'Romance'), pace('Slowburn')), field(genre(), pace())]) {
            const first = compilePromptOptions(template, sets);
            expect(first.errors).toEqual([]);
            expect(promptOptionsTemplate(first.content, first.options)).toBe(template);
            expect(compilePromptOptions(promptOptionsTemplate(first.content, first.options), first.options)).toEqual(first);
        }
    });

    test('named sets go to their own place, the rest to the plain placeholder', () => {
        const { content, options } = compilePromptOptions('{{options:: gENRE }}|{{options}}', field(genre('Comedy'), pace('Fast')));
        expect(content).toBe('{{// nn-options genre1}}- Comedy text{{// /nn-options}}|{{// nn-options}}- Fast text{{// /nn-options}}');
        expect(options.auto).toBeUndefined();
        const all = compilePromptOptions('{{options::Genre}}{{options::Pace}}', field(genre(), pace()));
        expect(all.content).not.toContain('{{// nn-options}}');
        expect(all.options.auto).toBeUndefined();
    });

    test.each([
        ['{{options::Mood}}', { code: 'unknown-set', name: 'Mood' }],
        ['{{options}} {{options}}', { code: 'duplicate-all' }],
        ['{{options::Genre}} {{options::genre}}', { code: 'duplicate-set', name: 'genre' }],
        ['{{setvar::a::{{options::Genre}}{{options::Pace}}}}', { code: 'shared-frame' }],
    ])('reports %s and still compiles without it', (template, error) => {
        const result = compilePromptOptions(template, field(genre('Comedy'), pace('Fast')));
        expect(result.errors).toEqual([error]);
        expect(result.content.match(/Comedy text/g)).toHaveLength(1);
        expect(result.content.match(/Fast text/g)).toHaveLength(1);
        expect(stripPromptOptionMarkers(result.content)).not.toContain('{{options');
    });

    test('switches options with the rules of each set', () => {
        const any = togglePromptOption(field(genre('Comedy'), pace('Slowburn')), 'genre1', 'g1', true);
        expect(any.sets[0].options.map(item => item.on)).toEqual([true, true, false]);
        const one = togglePromptOption(any, 'pace01', 'p1', true);
        expect(one.sets[1].options.map(item => item.on)).toEqual([false, true]);
        expect(togglePromptOption(one, 'pace01', 'p1', false).sets[1].options.map(item => item.on)).toEqual([false, false]);
        expect(togglePromptOption(one, 'pace01', 'p1', true)).toBeNull();
        expect(togglePromptOption(one, 'pace01', 'gone', true)).toBeNull();
        expect(togglePromptOption(undefined, 'pace01', 'p1', true)).toBeNull();
    });

    test('cleans stored data and enforces the limits', () => {
        const value = normalisePromptOptions({
            sets: [
                { id: 'all', name: '  A {{set}}  ', pick: 'one', options: [option('x', 'One', true), option('x', 'Two', true), { name: ' ', text: ' ' }, null] },
                { id: 'empty1', name: 'Empty', options: [] },
                null,
                { id: 'big001', name: 'B'.repeat(90), pick: 'odd', options: Array.from({ length: 80 }, (_, index) => option(`o${index}`, `${index}`)) },
            ],
        });
        expect(value.sets).toHaveLength(2);
        expect(value.sets[0].id).not.toBe('all');
        expect(value.sets[0].name).toBe('A set');
        expect(value.sets[0].options.map(item => item.on)).toEqual([true, false]);
        expect(new Set(value.sets[0].options.map(item => item.id)).size).toBe(2);
        expect(value.sets[1]).toMatchObject({ pick: 'any' });
        expect(value.sets[1].name).toHaveLength(60);
        expect(value.sets[1].options).toHaveLength(60);
        expect(normalisePromptOptions({ sets: [] })).toBeNull();
        expect(normalisePromptOptions('nope')).toBeNull();
        expect(createPromptOptionId()).toMatch(/^[a-z0-9]{6}$/);
        expect(countPromptOptions(field(genre('Comedy'), pace()))).toEqual({ on: 1, total: 5 });
    });

    test('marker text inside an option cannot end the block early', () => {
        const sets = field({ ...genre(), options: [option('g0', 'X', true, 'a{{// /nn-op{{// /nn-options}}tions}}b{{// nn-options q}}c')] });
        const { content, options } = compilePromptOptions('Base', sets);
        expect(content).toBe('Base{{// nn-options}}\nabc{{// /nn-options}}');
        expect(promptOptionsTemplate(content, options)).toBe('Base');
    });

    describe('reconcile', () => {
        const saved = (template = 'Base', sets = field(genre('Comedy'))) => {
            const { content, options } = compilePromptOptions(template, sets);
            return { identifier: 'x', content, [PROMPT_OPTIONS_FIELD]: options };
        };

        test('leaves settled prompts and prompts without options alone', () => {
            expect(reconcilePromptOptions(saved())).toBe(false);
            for (const prompt of [
                { identifier: 'a', content: 'Text {{options}} {{// nn-options}}kept{{// /nn-options}}' },
                { identifier: 'b', content: 'Text', [PROMPT_OPTIONS_FIELD]: { sets: 'broken' } },
                { identifier: 'c', marker: true, [PROMPT_OPTIONS_FIELD]: field(genre('Comedy')) },
            ]) {
                const before = JSON.stringify(prompt);
                expect(reconcilePromptOptions(prompt)).toBe(false);
                expect(JSON.stringify(prompt)).toBe(before);
            }
            expect(hasPromptOptions(null)).toBe(false);
        });

        test('repairs edits made elsewhere', () => {
            const inside = saved();
            inside.content = inside.content.replace('Comedy text', 'edited');
            expect(reconcilePromptOptions(inside)).toBe(true);
            expect(inside.content).toBe(saved().content);

            const base = saved();
            base.content = base.content.replace('Base', 'New base');
            expect(reconcilePromptOptions(base)).toBe(false);

            const unmarked = saved('{{setvar::a::{{options}}}}');
            unmarked.content = 'Default text';
            expect(reconcilePromptOptions(unmarked)).toBe(true);
            expect(unmarked.content).toBe('Default text{{// nn-options}}\n- Comedy text{{// /nn-options}}');
            expect(unmarked[PROMPT_OPTIONS_FIELD].frames).toBeUndefined();

            const removed = saved('A {{setvar::a::keep {{options::Pace}}}} B {{options}}', field(genre('Comedy'), pace('Fast')));
            removed[PROMPT_OPTIONS_FIELD].sets.pop();
            expect(reconcilePromptOptions(removed)).toBe(true);
            expect(stripPromptOptionMarkers(removed.content)).toBe('A {{setvar::a::keep }} B - Comedy text');
        });
    });

    describe('chips', () => {
        const render = (sets, openSets) => renderPromptOptionsHtml({ identifier: 'p', [PROMPT_OPTIONS_FIELD]: field(...sets) }, { openSets, escape, labels });

        test('escape names and avoid the classes Preset Tools counts', () => {
            const html = render([{ id: 'set001', name: '<b>"', pick: 'one', options: [option('a1', '<img src=x>', true), option('a2', '', false, 'A long text without any name at all')] }]);
            expect(html).not.toContain('<img');
            expect(html).not.toContain('<b>');
            expect(html).toContain('&lt;img src=x&gt;');
            expect(html).toContain('A long text without any…');
            expect(html).toContain('aria-pressed="true"');
            for (const name of ['prompt-manager-toggle-action', 'fa-toggle-on', 'prompt-manager-inspect-action', 'completion_prompt_manager_prompt_name']) expect(html).not.toContain(name);
            expect(renderPromptOptionsHtml({ identifier: 'p', content: 'x' }, { escape, labels })).toBe('');
            expect(render([{ ...genre(), name: '' }])).toMatch(/is-unnamed.*aria-label="Options"/);
        });

        test('fold sets of more than six options to the ones that are on', () => {
            const many = (count, on) => ({ id: 'style1', name: 'Style', pick: 'any', options: Array.from({ length: count }, (_, index) => option(`s${index}`, `Style ${index}`, index < on)) });
            const chips = html => (html.match(/prompt-manager-option-chip"/g) ?? []).length;
            expect(chips(render([many(6, 0)]))).toBe(6);
            expect(render([many(6, 0)])).not.toContain('option-more');
            expect(chips(render([many(9, 1)]))).toBe(1);
            expect(render([many(9, 1)])).toMatch(/aria-expanded="false".*8 more.*fa-chevron-down/);
            expect(render([many(9, 0)])).toContain('9 options');
            const open = render([many(9, 1)], new Set(['p:style1']));
            expect(chips(open)).toBe(9);
            expect(open).toMatch(/aria-expanded="true".*Show fewer.*fa-chevron-up/);
        });
    });
});
