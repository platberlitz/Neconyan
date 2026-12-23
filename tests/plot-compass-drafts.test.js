import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const FOLDER = '../public/scripts/extensions/in-chat-agents/companion';
const first = { avatar: 'mira.png', chatId: 'one' };
const second = { avatar: 'mira.png', chatId: 'two' };
let drafts;
let stamps;

function draw(identity, scope = 'chat', saved = 'Saved plan') {
    const near = {
        '.ica--plot-objective-composer': { classList: { contains: name => name === 'ica--tpanel-plot-objective' } },
        '[data-agent-id]': { dataset: { agentId: 'plot' } },
        '[data-plot-identity]': { dataset: { plotIdentity: stamps.stampPlotCompassIdentity(identity) } },
    };
    const control = {
        dataset: { role: 'plot-compass-objective', plotScope: scope, plotSavedValue: saved },
        value: saved,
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
        drafts.leavePlotCompassDrafts(first);
        expect(draw(first).value).toBe('A draft');
        expect(draw(first, 'chat', 'Saved elsewhere').value).toBe('Saved elsewhere');
    });

    test.each(['global', 'character', 'chat'])('the %s level drops it once another chat opens', scope => {
        type(draw(first, scope), 'A draft');
        expect(draw(second, scope).value).toBe('Saved plan');
        expect(draw(first, scope).value).toBe('Saved plan');
    });

    test('drops it when the other chat opened with the panel closed', () => {
        type(draw(first), 'A draft');
        drafts.leavePlotCompassDrafts(second);
        expect(draw(first).value).toBe('Saved plan');
    });

    test('follows a rename that is announced after the redraw, then drops on leaving', () => {
        type(draw(first), 'A draft');
        const renamed = { ...first, chatId: 'The missing letter' };
        draw(renamed);
        stamps.recordPlotCompassRename(first, renamed);
        expect(draw(renamed).value).toBe('A draft');
        draw(second);
        expect(draw(renamed).value).toBe('Saved plan');
    });
});
