import { describe, test, expect, jest, beforeAll, beforeEach } from '@jest/globals';

const defaultCharName = 'Bob';

const substituteCharMacro = (content, name, postProcessFn) => {
    const resolved = typeof postProcessFn === 'function' ? postProcessFn(name) : name;
    return String(content ?? '').replaceAll('{{char}}', resolved);
};

const substituteParamsMock = jest.fn((content, options = {}) => {
    const charName = options?.name2Override ?? defaultCharName;
    return substituteCharMacro(content, charName, options?.postProcessFn);
});

const substituteParamsExtendedMock = jest.fn((content, _additionalMacro = {}, postProcessFn = undefined) => {
    return substituteCharMacro(content, defaultCharName, postProcessFn);
});

const extensionSettingsMock = {
    regex: [],
    disabledExtensions: [],
    character_allowed_regex: [],
    preset_allowed_regex: {},
};

let RegexProvider;
let getRegexedString;
let regex_placement;
let runRegexScript;
let substitute_find_regex;

describe('regex engine speaker macro overrides', () => {
    beforeAll(async () => {
        jest.resetModules();

        const { regexFromString } = await import('../public/scripts/regex-utils.js');

        await jest.unstable_mockModule('../public/lib.js', () => ({
            lodash: {},
        }));

        await jest.unstable_mockModule('../public/script.js', () => ({
            characters: [],
            saveSettingsDebounced: jest.fn(),
            substituteParams: substituteParamsMock,
            substituteParamsExtended: substituteParamsExtendedMock,
            this_chid: undefined,
        }));

        await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({
            extension_settings: extensionSettingsMock,
            writeExtensionField: jest.fn(),
        }));

        await jest.unstable_mockModule('../public/scripts/preset-manager.js', () => ({
            getPresetManager: jest.fn(() => null),
        }));

        await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
            regexFromString,
        }));

        const engine = await import('../public/scripts/extensions/regex/engine.js');
        RegexProvider = engine.RegexProvider;
        getRegexedString = engine.getRegexedString;
        regex_placement = engine.regex_placement;
        runRegexScript = engine.runRegexScript;
        substitute_find_regex = engine.substitute_find_regex;
    });

    beforeEach(() => {
        jest.clearAllMocks();
        RegexProvider.instance.clear();
        extensionSettingsMock.regex = [];
        extensionSettingsMock.disabledExtensions = [];
    });

    test('passes characterOverride to findRegex (RAW), trimStrings, and replaceString', () => {
        const script = {
            findRegex: '/^{{char}}: (.+)$/',
            replaceString: '{{char}} said: $1',
            trimStrings: ['{{char}}-trim '],
            substituteRegex: substitute_find_regex.RAW,
        };

        const result = runRegexScript(script, 'Alice: Alice-trim hello', {
            characterOverride: 'Alice',
        });

        expect(result).toBe('Alice said: hello');
        expect(substituteParamsExtendedMock).not.toHaveBeenCalled();
        expect(substituteParamsMock).toHaveBeenNthCalledWith(1, '/^{{char}}: (.+)$/', { name2Override: 'Alice' });
        expect(substituteParamsMock).toHaveBeenNthCalledWith(2, '{{char}}-trim ', { name2Override: 'Alice' });
        expect(substituteParamsMock).toHaveBeenNthCalledWith(3, '{{char}} said: hello', { name2Override: 'Alice' });
    });

    test('escapes regex metacharacters in characterOverride when substituteRegex is ESCAPED', () => {
        const script = {
            findRegex: '/^{{char}}: (.+)$/',
            replaceString: '[{{char}}] $1',
            trimStrings: ['[{{char}}] '],
            substituteRegex: substitute_find_regex.ESCAPED,
        };

        // Without escaping, "Dr. (Alice)" would treat "." as any char and "(Alice)" as a capture group.
        const nonMatching = runRegexScript(script, 'DrX Alice: hello', {
            characterOverride: 'Dr. (Alice)',
        });
        expect(nonMatching).toBe('DrX Alice: hello');

        jest.clearAllMocks();
        RegexProvider.instance.clear();

        const matching = runRegexScript(script, 'Dr. (Alice): [Dr. (Alice)] hello', {
            characterOverride: 'Dr. (Alice)',
        });

        expect(matching).toBe('[Dr. (Alice)] hello');
        expect(substituteParamsExtendedMock).not.toHaveBeenCalled();
        expect(substituteParamsMock).toHaveBeenNthCalledWith(1, '/^{{char}}: (.+)$/', {
            name2Override: 'Dr. (Alice)',
            postProcessFn: expect.any(Function),
        });
        expect(substituteParamsMock).toHaveBeenNthCalledWith(2, '[{{char}}] ', { name2Override: 'Dr. (Alice)' });
        expect(substituteParamsMock).toHaveBeenNthCalledWith(3, '[{{char}}] hello', { name2Override: 'Dr. (Alice)' });
    });

    test('applies characterOverride to trimStrings and replaceString when substituteRegex is NONE', () => {
        const script = {
            findRegex: '/^Speaker: (.+)$/',
            replaceString: '{{char}} -> $1',
            trimStrings: ['{{char}}: '],
            substituteRegex: substitute_find_regex.NONE,
        };

        const result = runRegexScript(script, 'Speaker: Dr. (Alice): wave', {
            characterOverride: 'Dr. (Alice)',
        });

        expect(result).toBe('Dr. (Alice) -> wave');
        expect(substituteParamsExtendedMock).not.toHaveBeenCalled();
        expect(substituteParamsMock).toHaveBeenNthCalledWith(1, '{{char}}: ', { name2Override: 'Dr. (Alice)' });
        expect(substituteParamsMock).toHaveBeenNthCalledWith(2, '{{char}} -> wave', { name2Override: 'Dr. (Alice)' });
    });

    test.each([undefined, ''])('falls back to default character when characterOverride is %p', (characterOverride) => {
        const script = {
            findRegex: '/^{{char}}: (.+)$/',
            replaceString: '{{char}} -> $1',
            trimStrings: ['{{char}}-'],
            substituteRegex: substitute_find_regex.RAW,
        };

        const result = runRegexScript(script, 'Bob: Bob-hi', { characterOverride });

        expect(result).toBe('Bob -> hi');
        expect(substituteParamsExtendedMock).toHaveBeenCalledWith('/^{{char}}: (.+)$/');
        expect(substituteParamsMock).toHaveBeenNthCalledWith(1, '{{char}}-', {});
        expect(substituteParamsMock).toHaveBeenNthCalledWith(2, '{{char}} -> hi', {});
    });

    test('falls back to substituteParamsExtended for ESCAPED when characterOverride is empty', () => {
        const script = {
            findRegex: '/^{{char}}: (.+)$/',
            replaceString: '{{char}} -> $1',
            trimStrings: [],
            substituteRegex: substitute_find_regex.ESCAPED,
        };

        const result = runRegexScript(script, 'Bob: hello', { characterOverride: '' });

        expect(result).toBe('Bob -> hello');
        expect(substituteParamsExtendedMock).toHaveBeenCalledWith('/^{{char}}: (.+)$/', {}, expect.any(Function));
        expect(substituteParamsMock).toHaveBeenCalledWith('{{char}} -> hello', {});
    });

    test('interpolates {{match}}, numbered, and named captures with trimStrings before final {{char}} substitution', () => {
        const script = {
            findRegex: '/^(?<speaker>{{char}}): (\\S+) (.+)$/',
            replaceString: '{{char}} | $<speaker> | $2 | {{match}}',
            trimStrings: ['{{char}}-'],
            substituteRegex: substitute_find_regex.RAW,
        };

        const result = runRegexScript(script, 'Alice: Alice-wave Alice-smiles', {
            characterOverride: 'Alice',
        });

        expect(result).toBe('Alice | Alice | wave | Alice: wave smiles');
    });

    test('getRegexedString propagates characterOverride end-to-end for AI_OUTPUT', () => {
        extensionSettingsMock.regex = [
            {
                id: 'speaker-macro-test',
                scriptName: 'Speaker Macro Test',
                findRegex: '/^{{char}}: (.+)$/',
                replaceString: '{{char}}* $1',
                trimStrings: ['{{char}}! '],
                placement: [regex_placement.AI_OUTPUT],
                disabled: false,
                markdownOnly: false,
                promptOnly: false,
                runOnEdit: false,
                substituteRegex: substitute_find_regex.ESCAPED,
                minDepth: null,
                maxDepth: null,
            },
        ];

        const result = getRegexedString('Alice: Alice! greetings', regex_placement.AI_OUTPUT, {
            characterOverride: 'Alice',
        });

        expect(result).toBe('Alice* greetings');
        expect(substituteParamsMock).toHaveBeenNthCalledWith(1, '/^{{char}}: (.+)$/', {
            name2Override: 'Alice',
            postProcessFn: expect.any(Function),
        });
        expect(substituteParamsMock).toHaveBeenNthCalledWith(2, '{{char}}! ', { name2Override: 'Alice' });
        expect(substituteParamsMock).toHaveBeenNthCalledWith(3, '{{char}}* greetings', { name2Override: 'Alice' });
    });
});
