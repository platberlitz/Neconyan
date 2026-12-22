import { describe, expect, jest, test } from '@jest/globals';
import { compilePromptOptions } from '../public/scripts/prompt-options.js';
import { managerFixture, renderedManagerFixture } from './pinned-prompt-test-support.js';

const genre = pick => ({ sets: [{ id: 'genre1', name: 'Genre', pick, options: [
    { id: 'comedy', name: 'Comedy', text: 'Be funny.', on: true },
    { id: 'romanc', name: 'Romance', text: 'Be tender.', on: false },
] }] });

function giveOptions(manager, identifier = 'a', pick = 'any', template = 'Base') {
    const { content, options } = compilePromptOptions(template, genre(pick));
    return Object.assign(manager.getPromptById(identifier), { content, neconyan_options: options });
}
const page = { document: { activeElement: null, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] }, window: { matchMedia: () => ({ matches: false }) }, HTMLElement: class {} };
const lifecycle = { './prompt-manager-lifecycle/index.js': { resolvePromptManagerScrollRestore: () => ({ shouldRestore: false }) } };
const plain = value => JSON.parse(JSON.stringify(value));

describe('switching an option inside a prompt', () => {
    test('recompiles the prompt, clears stale variables and the token count, and saves once', async () => {
        const f = await managerFixture(lifecycle, page);
        const prompt = giveOptions(f.manager);
        const before = prompt.content;
        expect(f.manager.setPromptOption('a', 'genre1', 'romanc', true)).toBe(true);
        expect(prompt.content).toBe('Base{{// nn-options}}\nBe funny.\nBe tender.{{// /nn-options}}');
        expect(f.cleanupStale.mock.calls).toEqual([[before, prompt.content]]);
        expect(f.counts.a).toBeNull();
        expect(f.emit).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(f.emit.mock.calls[0])).toContain('options');
        expect(f.manager.render).toHaveBeenCalledTimes(1);
        expect(f.manager.saveServiceSettings).toHaveBeenCalledTimes(1);
    });

    test('moves the choice in an Only one set, and pressing it again clears it', async () => {
        const f = await managerFixture(lifecycle, page);
        const prompt = giveOptions(f.manager, 'a', 'one');
        f.manager.setPromptOption('a', 'genre1', 'romanc', true);
        expect(prompt.neconyan_options.sets[0].options.map(option => option.on)).toEqual([false, true]);
        expect(prompt.content).not.toContain('Be funny.');
        f.manager.setPromptOption('a', 'genre1', 'romanc', false);
        expect(prompt.content).toBe('Base{{// nn-options}}{{// /nn-options}}');
    });

    test('leaves the variables alone while the prompt itself is off', async () => {
        const f = await managerFixture(lifecycle, page);
        giveOptions(f.manager, 'b');
        expect(f.manager.setPromptOption('b', 'genre1', 'romanc', true)).toBe(true);
        expect(f.cleanupStale).not.toHaveBeenCalled();
    });

    test('refuses while a preset is changing and for anything that is not there', async () => {
        const f = await managerFixture(lifecycle, page);
        giveOptions(f.manager);
        const before = JSON.stringify(f.manager.serviceSettings);
        f.manager.isPresetChanging = true;
        expect(f.manager.setPromptOption('a', 'genre1', 'romanc', true)).toBe(false);
        f.manager.isPresetChanging = false;
        for (const args of [['b', 'genre1', 'romanc', true], ['a', 'nope00', 'romanc', true], ['a', 'genre1', 'nope00', true], ['a', 'genre1', 'romanc'], ['missing', 'genre1', 'romanc', true]]) {
            expect(f.manager.setPromptOption(...args)).toBe(false);
        }
        expect(JSON.stringify(f.manager.serviceSettings)).toBe(before);
        expect(f.manager.saveServiceSettings).not.toHaveBeenCalled();
    });

    test('row chips call it, and a stale row does nothing', async () => {
        const f = await renderedManagerFixture();
        giveOptions(f.manager);
        await f.manager.renderPromptManagerListItems();
        const chips = f.manager.listElement.querySelectorAll('.prompt-manager-option-chip');
        expect(chips.map(chip => chip.attrs['aria-pressed'])).toEqual(['true', 'false']);
        f.manager.setPromptOption = jest.fn();
        chips[1].click();
        expect(f.manager.setPromptOption.mock.calls).toEqual([['a', 'genre1', 'romanc', true]]);
        f.manager.serviceSettings.preset_settings_openai = 'B';
        chips[0].click();
        expect(f.manager.setPromptOption).toHaveBeenCalledTimes(1);
    });
});

describe('presets from elsewhere', () => {
    test('loading rebuilds a prompt whose text was edited in another app, and nothing else', async () => {
        const f = await managerFixture(lifecycle, page);
        const prompt = giveOptions(f.manager);
        prompt.content = 'Edited elsewhere';
        const others = plain(f.manager.serviceSettings.prompts.slice(1));
        f.manager.sanitizeServiceSettings();
        expect(prompt.content).toBe('Edited elsewhere{{// nn-options}}\nBe funny.{{// /nn-options}}');
        expect(plain(f.manager.serviceSettings.prompts.slice(1, others.length + 1))).toEqual(others);
    });
});
