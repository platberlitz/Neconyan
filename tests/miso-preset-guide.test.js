import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';
import {
    PRESET_GUIDE_QUESTIONS,
    createDefaultPresetAnswers,
    describePresetStart,
    presetGuideLabel,
    recommendPresetStart,
} from '../public/scripts/miso-preset-guide.js';

describe('Miso preset guide', () => {
    test('starts from the built-in instructions and balanced values', () => {
        const defaults = { mainPrompt: null, maxTokens: 500, temperature: 1 };
        expect(recommendPresetStart()).toEqual(defaults);
        expect(recommendPresetStart(createDefaultPresetAnswers())).toEqual(defaults);
        expect(recommendPresetStart({ purpose: 'nope', length: 'nope', tone: 'nope' })).toEqual(defaults);
    });

    test.each([
        ['short', 250],
        ['medium', 500],
        ['long', 900],
    ])('%s replies allow %i tokens', (length, maxTokens) => {
        expect(recommendPresetStart({ length }).maxTokens).toBe(maxTokens);
    });

    test.each([
        ['steady', 0.7],
        ['balanced', 1],
        ['playful', 1.15],
    ])('%s writing uses temperature %f', (tone, temperature) => {
        expect(recommendPresetStart({ tone }).temperature).toBe(temperature);
    });

    test('only story writing and everyday chat replace the Main Prompt', () => {
        expect(recommendPresetStart({ purpose: 'roleplay' }).mainPrompt).toBeNull();
        expect(recommendPresetStart({ purpose: 'story' }).mainPrompt).toMatch(/^Continue the story as its narrator\./);
        expect(recommendPresetStart({ purpose: 'chat' }).mainPrompt).toMatch(/^You are \{\{char\}\}, chatting with \{\{user\}\}\./);
    });

    test('describes the same values it recommends', () => {
        expect(describePresetStart()).toEqual({ purpose: 'Roleplay', maxTokens: '500', temperature: '1.0' });
        expect(describePresetStart({ purpose: 'story', length: 'long', tone: 'playful' }))
            .toEqual({ purpose: 'Story writing', maxTokens: '900', temperature: '1.15' });
    });

    test('its short answers are found under keys of their own and read the same in English', () => {
        const labels = translate => PRESET_GUIDE_QUESTIONS.slice(1).map(question => question.choices.map(choice => presetGuideLabel(choice.label, translate)));
        expect(labels(text => text)).toEqual([['Short', 'Medium', 'Long'], ['Steady', 'Balanced', 'Playful']]);
        expect(labels((text, key) => key ?? text)).toEqual([
            ['scoped.miso_preset.short', 'Medium', 'scoped.miso_preset.long'],
            ['scoped.miso_preset.steady', 'Balanced', 'scoped.miso_preset.playful'],
        ]);
    });

    test('asks three questions with three choices and loads nothing else', () => {
        expect(PRESET_GUIDE_QUESTIONS.map(question => question.choices.length)).toEqual([3, 3, 3]);
        const source = readFileSync(new URL('../public/scripts/miso-preset-guide.js', import.meta.url), 'utf8');
        expect(source).not.toMatch(/^import |import\(/m);
    });
});
