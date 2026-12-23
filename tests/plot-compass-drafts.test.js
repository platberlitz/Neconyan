import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const FOLDER = '../public/scripts/extensions/in-chat-agents/companion';
const first = { avatar: 'mira.png', chatId: 'one' };
const other = { avatar: 'other.png', chatId: 'one' };
const second = { avatar: 'mira.png', chatId: 'two' };
let drafts;
let stamps;

function draw(identity, scope = 'chat', saved = 'Saved plan', { role = 'plot-compass-objective', goal, surface = 'ica--tpanel-plot-objective' } = {}) {
    const near = {
        '.ica--plot-objective-composer': { classList: { contains: name => name === surface } },
        '[data-agent-id]': { dataset: { agentId: 'plot' } },
        '[data-plot-identity]': { dataset: { plotIdentity: stamps.stampPlotCompassIdentity(identity) } },
    };
    const control = {
        dataset: { role, plotScope: scope, plotSavedValue: saved, ...(goal && { plotGoal: goal }) },
        value: saved,
        checked: saved === 'true',
        closest: selector => near[selector] ?? null,
        matches: () => true,
        querySelectorAll: () => [],
    };
    drafts.restorePlotCompassDrafts([control]);
    return control;
}

function type(control, value) {
    control.value = value;
    drafts.rememberPlotCompassDraft(control);
}

describe('unsaved Plot Compass text', () => {
    beforeEach(async () => {
        jest.resetModules();
        drafts = await import(`${FOLDER}/plot-compass-drafts.js`);
        stamps = await import(`${FOLDER}/plot-compass-stamp.js`);
    });

    test('survives a redraw of the same chat until its saved value changes', () => {
        type(draw(first), 'A draft');
        expect(draw(first).value).toBe('A draft');
        expect(draw(first, 'chat', 'Saved elsewhere').value).toBe('Saved elsewhere');
    });

    describe.each(['ica--tpanel-plot-objective', 'ica--companion-plot-objective'])('in %s', surface => {
        test.each([
            ['chat objective', 'chat', { role: 'plot-compass-objective' }],
            ['card objective', 'character', { role: 'plot-compass-objective' }],
            ['character objectives', 'chat', { role: 'plot-compass-goal', goal: 'character' }],
            ['short-term objectives', 'chat', { role: 'plot-compass-goal', goal: 'shortTerm' }],
            ['long-term objectives', 'character', { role: 'plot-compass-goal', goal: 'longTerm' }],
            ['trope list', 'chat', { role: 'trope-guard-tropes' }],
        ])('an unsaved %s comes back only where it was typed', (_, scope, field) => {
            const options = { ...field, surface };
            type(draw(first, scope, '', options), 'A draft');
            for (const elsewhere of [other, { groupId: 'g1', chatId: 'one' }]) {
                expect(draw(elsewhere, scope, '', options).value).toBe('');
            }
            expect(draw(second, scope, '', options).value).toBe(scope === 'chat' ? '' : 'A draft');
            expect(draw(first, scope, '', options).value).toBe('A draft');
        });

        test.each(['plot-compass-enabled', 'trope-guard-enabled'])('an unsaved %s switch comes back only where it was changed', role => {
            const control = draw(first, 'chat', 'true', { role, surface });
            control.checked = false;
            drafts.rememberPlotCompassDraft(control);
            expect(draw(second, 'chat', 'true', { role, surface }).checked).toBe(true);
            expect(draw(first, 'chat', 'true', { role, surface }).checked).toBe(false);
        });
    });

    test('global text comes back anywhere', () => {
        type(draw(first, 'global'), 'A draft');
        for (const identity of [second, other, { groupId: 'g1', chatId: 'one' }]) expect(draw(identity, 'global').value).toBe('A draft');
    });

    test('saved text is not brought back later', () => {
        const control = draw(first);
        type(control, 'A draft');
        drafts.forgetPlotCompassDrafts([control]);
        draw(second);
        expect(draw(first).value).toBe('Saved plan');
    });

    test('follows a rename that is announced after the redraw', () => {
        type(draw(first), 'A draft');
        const renamed = { ...first, chatId: 'The missing letter' };
        expect(draw(renamed).value).toBe('Saved plan');
        stamps.recordPlotCompassRename(first, renamed);
        expect(draw(second).value).toBe('Saved plan');
        expect(draw(renamed).value).toBe('A draft');
        // A new chat that takes the old name is a different chat.
        expect(draw(first).value).toBe('Saved plan');
    });
});
