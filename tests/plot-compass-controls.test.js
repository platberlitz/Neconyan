import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ translate: text => text }));
await jest.unstable_mockModule('../public/scripts/utils.js', () => ({ escapeHtml: value => String(value) }));
await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/companion/plot-compass-context.js', () => ({
    getPlotCompassIdentity: () => ({ avatar: 'mira.png', chatId: 'one' }),
}));
const { buildPlotCompassControls, markPlotCompassControlsSaved, readPlotCompassControls, submitPlotCompassOnEnter } = await import('../public/scripts/extensions/in-chat-agents/companion/plot-compass-controls.js');

const viewState = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/companion/view-state.js', import.meta.url), 'utf8');
const reconcilePlotObjective = vm.runInNewContext(`${viewState.match(/^function reconcilePlotObjective\([\s\S]*?^}/m)[0]}\nreconcilePlotObjective`);

describe('Plot Compass controls', () => {
    test('shows three independent fields with matching switches instead of a scope selector', () => {
        const html = buildPlotCompassControls({ settings: { plotCompassObjective: 'Saved global' } });
        expect(html.match(/data-role="plot-compass-objective"/g)).toHaveLength(3);
        expect(html.match(/data-role="plot-compass-enabled"/g)).toHaveLength(3);
        expect(html).toContain('class="ica--plot-objective-list"');
        expect(html.match(/rows="1"/g)).toHaveLength(3);
        expect(html).not.toContain('<select');
        expect(html).toContain('Saved global');
        expect(html).toContain('This character card');
        expect(html).toContain('This chat only');
    });

    test('reads all available fields, retaining the text of a disabled objective', () => {
        // The editor temporarily disables every control before reading its values.
        const inputs = ['global', 'character', 'chat'].map(scope => ({ dataset: { plotScope: scope, plotAvailable: String(scope !== 'character') }, value: `${scope} draft`, disabled: true }));
        const element = { querySelectorAll: () => inputs, querySelector: selector => ({ checked: !selector.includes('global') }) };
        expect(readPlotCompassControls(element)).toEqual([
            { scope: 'global', objective: 'global draft', enabled: false },
            { scope: 'chat', objective: 'chat draft', enabled: true },
        ]);
    });

    test('disables unavailable local scopes in the editor without disabling global editing', () => {
        const html = buildPlotCompassControls({}, { editor: true, identity: {} });
        expect(html.match(/ disabled/g)).toHaveLength(4);
        expect(html).not.toContain('data-action=');
        expect(html).toContain('Save the agent to apply changes.');
    });

    test('Enter submits once while composition and modified keys do not submit', () => {
        const click = jest.fn();
        const event = { key: 'Enter', preventDefault: jest.fn(), stopPropagation: jest.fn(),
            currentTarget: { closest: () => ({ querySelector: () => ({ click }) }) } };
        submitPlotCompassOnEnter(event);
        expect(click).toHaveBeenCalledTimes(1);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
        for (const variant of [{ isComposing: true }, { originalEvent: { isComposing: true } }, { keyCode: 229 }, { shiftKey: true }, { repeat: true }]) {
            submitPlotCompassOnEnter({ ...event, ...variant });
        }
        expect(click).toHaveBeenCalledTimes(1);
    });

    test('a save becomes the baseline at once, so a change made before the delayed redraw stays', () => {
        const controls = () => [
            { dataset: { role: 'plot-compass-enabled', plotScope: 'character', plotSavedValue: 'false' }, checked: true },
            { dataset: { role: 'plot-compass-objective', plotScope: 'global', plotSavedValue: '' }, value: 'Keep a hopeful tone' },
        ];
        // The redraw that lands after the save renders the saved values.
        const redraw = [{ checked: true }, { value: 'Keep a hopeful tone' }];
        const afterSave = marked => {
            const [toggle, field] = controls();
            if (marked) markPlotCompassControlsSaved([toggle, field, { dataset: { role: 'plot-compass-save' } }]);
            toggle.checked = false;
            field.value = 'An unsaved shared idea';
            reconcilePlotObjective(toggle, redraw[0]);
            reconcilePlotObjective(field, redraw[1]);
            return { checked: toggle.checked, value: field.value, baselines: [toggle.dataset.plotSavedValue, field.dataset.plotSavedValue] };
        };
        expect(afterSave(true)).toEqual({ checked: false, value: 'An unsaved shared idea', baselines: ['true', 'Keep a hopeful tone'] });
        // Without the new baseline, switching the toggle back looked untouched and the redraw undid it.
        expect(afterSave(false)).toEqual({ checked: true, value: 'An unsaved shared idea', baselines: ['true', ''] });
        expect(() => markPlotCompassControlsSaved(undefined)).not.toThrow();
    });

    test('the objective field keeps its stylesheet rules for the layer class it shares with Trope Guard', () => {
        const styleCss = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/style.css', import.meta.url), 'utf8');
        expect(styleCss).toMatch(/body\.neconyan \.ica--plot-objective-layer textarea \{[^}]*min-height: 44px;[^}]*resize: vertical;/);
        expect(styleCss).toContain('body.neconyan .ica--plot-objective-layer .ica--textarea-fullscreen-wrapper textarea {');
        expect(styleCss).toContain('body.neconyan .ica--plot-objective-layer .ica--textarea-fullscreen-toggle {');
    });
});
