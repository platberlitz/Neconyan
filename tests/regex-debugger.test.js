/* global globalThis */
import { describe, test, expect, jest, beforeAll, beforeEach } from '@jest/globals';
import fs from 'node:fs';

const readSource = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');

function mockNames(names, overrides = {}) {
    const factory = {};
    for (const name of names) {
        factory[name] = overrides[name] ?? jest.fn();
    }
    return () => ({ ...factory, ...overrides });
}

describe('regex debugger escaping and selector safety', () => {
    let executeRegexScriptForDebugging;
    let buildReplacementHtml;
    const substituteParams = jest.fn(value => value);

    beforeEach(() => {
        substituteParams.mockImplementation(value => value);
    });

    beforeAll(async () => {
        jest.resetModules();
        const libNames = ['lodash', 'Fuse', 'DOMPurify', 'hljs', 'localforage', 'Handlebars', 'Bowser', 'DiffMatchPatch',
            'Readability', 'isProbablyReaderable', 'SVGInject', 'showdown', 'moment', 'seedrandom', 'Popper', 'droll',
            'morphdom', 'slideToggle', 'chalk', 'yaml', 'chevrotain', 'gzipSync', 'gzip', 'sha256'];
        await jest.unstable_mockModule('../public/lib.js', () => {
            const stubs = Object.fromEntries(libNames.map(name => [name, {}]));
            return { ...stubs, default: stubs };
        });

        await jest.unstable_mockModule('../public/script.js', mockNames([
            'characters', 'chat', 'eventSource', 'event_types', 'generateRaw', 'getCurrentChatId', 'getRequestHeaders',
            'is_send_press', 'messageFormatting', 'name1', 'name2', 'reloadCurrentChat', 'saveSettingsDebounced',
            'substituteParams', 'substituteParamsExtended', 'this_chid',
        ], {
            this_chid: undefined,
            characters: [],
            chat: [],
            event_types: { APP_READY: 'app_ready' },
            eventSource: { on: jest.fn() },
            substituteParams,
            substituteParamsExtended: jest.fn(value => value),
        }));
        await jest.unstable_mockModule('../public/scripts/extensions/regex/ai-draft.js', mockNames([
            'CURRENT_CONNECTION_ID', 'listRegexDraftProfiles', 'requestRegexDraft', 'resolveRegexDraftProfileId', 'trimRegexDraftSample', 'setupRegexAiDraft',
        ], { CURRENT_CONNECTION_ID: '__current__' }));
        await jest.unstable_mockModule('../public/scripts/extensions/regex/helpers.js', mockNames([
            'countRegexMatches', 'filterRegexScriptRows', 'setupRegexEditorHelpers',
        ]));

        const utilNames = [...readSource('../public/scripts/utils.js').matchAll(/^export (?:async function|function|const|let|class) (\w+)/gm)]
            .map(match => match[1]);
        const escapeHtml = str => String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
        const regexFromString = input => {
            const match = String(input ?? '').match(/^\/([\s\S]*)\/([a-z]*)$/i);
            return match ? new RegExp(match[1], match[2]) : new RegExp(String(input ?? ''));
        };
        const primitives = await import('../public/scripts/macro-primitives.js');
        await jest.unstable_mockModule('../public/scripts/utils.js', mockNames(utilNames, { ...primitives, escapeHtml, regexFromString }));
        await jest.unstable_mockModule('../public/scripts/extensions.js', mockNames(['extension_settings', 'getContext', 'renderExtensionTemplateAsync', 'saveMetadataDebounced', 'writeExtensionField'], { extension_settings: { regex: [] } }));
        await jest.unstable_mockModule('../public/scripts/popup.js', mockNames(['POPUP_RESULT', 'POPUP_TYPE', 'Popup', 'callGenericPopup'], { POPUP_RESULT: {}, POPUP_TYPE: {}, Popup: class {} }));
        await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: strings => strings.join(''), translate: text => text, getCurrentLocale: () => 'en', localizeMessage: text => text }));
        await jest.unstable_mockModule('../public/scripts/group-chats.js', mockNames(['groups', 'saveGroupChat', 'selected_group'], { groups: [], selected_group: null }));
        await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandParser.js', () => ({ SlashCommandParser: { addCommandObject: jest.fn() } }));
        await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommand.js', () => ({ SlashCommand: { fromProps: jest.fn() } }));
        await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandArgument.js', () => ({
            ARGUMENT_TYPE: {},
            SlashCommandArgument: { fromProps: jest.fn() },
            SlashCommandNamedArgument: { fromProps: jest.fn() },
        }));
        await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', () => ({ commonEnumProviders: {}, enumIcons: {} }));
        await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandEnumValue.js', () => ({ enumTypes: {}, SlashCommandEnumValue: class {} }));
        await jest.unstable_mockModule('../public/scripts/char-data.js', () => ({ regex_placement: {} }));
        await jest.unstable_mockModule('../public/scripts/preset-manager.js', () => ({ getPresetManager: jest.fn() }));
        await jest.unstable_mockModule('../public/scripts/util/AccountStorage.js', () => ({ accountStorage: { getItem: jest.fn(), setItem: jest.fn() } }));
        await jest.unstable_mockModule('../public/scripts/extensions/regex/engine.js', mockNames([
            'allowPresetScripts', 'allowScopedScripts', 'disallowPresetScripts', 'disallowScopedScripts',
            'getCurrentPresetAPI', 'getCurrentPresetName', 'getRegexScripts', 'getScriptsByType',
            'isPresetScriptsAllowed', 'isScopedScriptsAllowed', 'regex_placement', 'RegexProvider',
            'runRegexScript', 'saveScriptsByType', 'SCRIPT_TYPE_UNKNOWN', 'SCRIPT_TYPES', 'substitute_find_regex',
        ], { SCRIPT_TYPES: {}, regex_placement: {}, substitute_find_regex: {} }));
        await jest.unstable_mockModule('../public/scripts/templates.js', () => ({ renderTemplateAsync: jest.fn() }));
        await jest.unstable_mockModule('../public/scripts/power-user.js', () => ({ power_user: {} }));
        await jest.unstable_mockModule('../public/scripts/RossAscends-mods.js', () => ({ getSortableDelay: jest.fn() }));

        globalThis.jQuery = fn => {
            if (typeof fn === 'function') return;
            return { on: jest.fn(), find: jest.fn(), empty: jest.fn() };
        };
        globalThis.$ = globalThis.jQuery;

        ({ executeRegexScriptForDebugging, buildReplacementHtml } = await import('../public/scripts/extensions/regex/index.js'));
    });

    test('escapes highlightedOutput when findRegex fails to compile', () => {
        const rawText = '<b id="injected">formatted</b> & "quoted"';
        const result = executeRegexScriptForDebugging({ findRegex: '/[unclosed/', replaceString: 'x' }, rawText);

        expect(result.output).toBe(rawText);
        expect(result.error).toMatch(/^Compile error:/);
        expect(result.highlightedOutput).toBe('&lt;b id=&quot;injected&quot;&gt;formatted&lt;/b&gt; &amp; &quot;quoted&quot;');
        expect(result.highlightedOutput).not.toContain('<b');
    });

    test('escapes highlightedOutput when regex does not match', () => {
        const rawText = '<span id="inert">plain</span>';
        const result = executeRegexScriptForDebugging({ findRegex: '/nomatch/g', replaceString: 'x' }, rawText);

        expect(result.output).toBe(rawText);
        expect(result.error).toBeNull();
        expect(result.highlightedOutput).toBe('&lt;span id=&quot;inert&quot;&gt;plain&lt;/span&gt;');
    });

    test('debugger error banner and rule lookups avoid raw HTML and unescaped selector interpolation', () => {
        const source = readSource('../public/scripts/extensions/regex/index.js');
        expect(source).not.toContain('stepHeader.append($(`<div class=\'warning_text text_rose-500\'>${result.error}</div>`))');
        expect(source).toContain('stepHeader.append($(\'<div class="warning_text text_rose-500"></div>\').text(result.error));');
        expect(source).not.toContain('$(`#regex_debugger_rules [data-id="${scriptId}"]`)');
        expect(source).not.toContain('$(`#step-result-${scriptId}`)');
        expect(source).not.toContain('contentPanel.find(`#${targetId}`)');
    });

    test('expands {{match}}, $0, $01, multi-digit groups, and safe named groups', () => {
        const matchResult = executeRegexScriptForDebugging({
            findRegex: '/(?<word>c(a)t)/',
            replaceString: '{{match}}|{{MATCH}}9|$0|$01|$1|$2|$<word>|$<constructor>',
        }, 'cat');
        expect(matchResult.error).toBeNull();
        expect(matchResult.output).toBe('cat|cat9|cat|cat|cat|a|cat|');
        expect(matchResult.highlightedOutput).toContain('<mark class="red_hl">cat</mark> → ');
        expect(matchResult.highlightedOutput).toContain('<mark class="yellow_hl">cat</mark>');
        expect(matchResult.highlightedOutput).toContain('<mark class="yellow_hl">a</mark>');

        const hundredGroups = `${'x'.repeat(99)}z`;
        const hundredPattern = `/${'(x)'.repeat(99)}(z)/`;
        const hundredResult = executeRegexScriptForDebugging({
            findRegex: hundredPattern,
            replaceString: '[$100]',
        }, hundredGroups);
        expect(hundredResult.error).toBeNull();
        expect(hundredResult.output).toBe('[z]');
    });

    test('omits unmatched optional, out-of-range, and missing named groups in output and highlightedOutput', () => {
        const optional = executeRegexScriptForDebugging({ findRegex: '/(a)?b/', replaceString: '[$1]' }, 'b');
        expect(optional.error).toBeNull();
        expect(optional.output).toBe('[]');
        expect(optional.highlightedOutput).toBe('<mark class="red_hl">b</mark> → <mark class="green_hl">[</mark><mark class="green_hl">]</mark>');

        const outOfRange = executeRegexScriptForDebugging({ findRegex: '/(a)b/', replaceString: '[$9]' }, 'ab');
        expect(outOfRange.output).toBe('[]');
        expect(outOfRange.highlightedOutput).toBe('<mark class="red_hl">ab</mark> → <mark class="green_hl">[</mark><mark class="green_hl">]</mark>');

        const missingWithNamed = executeRegexScriptForDebugging({ findRegex: '/(?<ok>a)b/', replaceString: '[$<ok>|$<missing>]' }, 'ab');
        expect(missingWithNamed.output).toBe('[a|]');
        expect(missingWithNamed.highlightedOutput).toBe('<mark class="red_hl">ab</mark> → <mark class="green_hl">[</mark><mark class="yellow_hl">a</mark><mark class="green_hl">|</mark><mark class="green_hl">]</mark>');

        const missingWithoutNamed = executeRegexScriptForDebugging({ findRegex: '/ab/', replaceString: '[$<missing>]' }, 'ab');
        expect(missingWithoutNamed.output).toBe('[]');
        expect(missingWithoutNamed.highlightedOutput).toBe('<mark class="red_hl">ab</mark> → <mark class="green_hl">[</mark><mark class="green_hl">]</mark>');
    });

    test('keeps $$, $&, $`, and $\' literal in output and highlightedOutput', () => {
        const result = executeRegexScriptForDebugging({
            findRegex: '/b/',
            replaceString: '$$|$&|$`|\x24\x27',
        }, 'abc');
        expect(result.error).toBeNull();
        expect(result.output).toBe('a$$|$&|$`|\x24\x27c');
        expect(result.highlightedOutput).toBe('a<mark class="red_hl">b</mark> → <mark class="green_hl">$$|$&amp;|$`|$&#39;</mark>c');
    });

    test.each([
        { input: 'cat', findRegex: '/(cat)/', replaceString: '$1!$1', output: 'cat!cat', charsCaptured: 3, charsAdded: 4, charsRemoved: 0 },
        { input: 'a', findRegex: '/(?=(a))/g', replaceString: '$1', output: 'aa', charsCaptured: 0, charsAdded: 1, charsRemoved: 0 },
        { input: 'abc', findRegex: '/(a)|bc/g', replaceString: '$1$1', output: 'aa', charsCaptured: 3, charsAdded: 1, charsRemoved: 2 },
    ])('counts added and removed characters per match for $findRegex', ({ input, findRegex, replaceString, ...expected }) => {
        const result = executeRegexScriptForDebugging({ findRegex, replaceString }, input);
        expect(result).toMatchObject(expected);
        expect(result.charsAdded - result.charsRemoved).toBe(result.output.length - input.length);
    });

    test('applies trimStrings with substituteParams and reports post-trim counts', () => {
        substituteParams.mockImplementation(value => value.replaceAll('{{user}}', 'Alice'));
        const result = executeRegexScriptForDebugging({
            findRegex: '/\\[([^\\]]+)\\]/g',
            replaceString: '($1)',
            trimStrings: ['{{user}}:', ' '],
        }, '[Alice: hi] [Alice: ]');
        expect(result.error).toBeNull();
        expect(result.output).toBe('(hi) ()');
        expect(result.charsCaptured).toBe(20);
        expect(result.charsAdded).toBe(4);
        expect(result.charsRemoved).toBe(18);
        expect(result.highlightedOutput).toBe(
            '<mark class="red_hl">[Alice: hi]</mark> → <mark class="green_hl">(</mark><mark class="yellow_hl">hi</mark><mark class="green_hl">)</mark>'
            + ' '
            + '<mark class="red_hl">[Alice: ]</mark> → <mark class="green_hl">(</mark><mark class="green_hl">)</mark>',
        );
    });

    test('respects non-global vs global flags, empty input, and leading lookbehind fast path', () => {
        const nonGlobal = executeRegexScriptForDebugging({ findRegex: '/cat/', replaceString: 'dog' }, 'cat cat');
        expect(nonGlobal.output).toBe('dog cat');
        expect(nonGlobal.highlightedOutput).toBe('<mark class="red_hl">cat</mark> → <mark class="green_hl">dog</mark> cat');

        const global = executeRegexScriptForDebugging({ findRegex: '/cat/g', replaceString: 'dog' }, 'cat cat');
        expect(global.output).toBe('dog dog');

        const empty = executeRegexScriptForDebugging({ findRegex: '/^/', replaceString: 'prefix' }, '');
        expect(empty).toEqual({
            output: '',
            highlightedOutput: '',
            error: null,
            charsCaptured: 0,
            charsAdded: 0,
            charsRemoved: 0,
        });

        const lbNonGlobal = executeRegexScriptForDebugging({ findRegex: '/(?<=MARK[\\s\\S]*)foo/', replaceString: 'bar' }, 'foo MARK foo foo');
        expect(lbNonGlobal.error).toBeNull();
        expect(lbNonGlobal.output).toBe('foo MARK bar foo');
        expect(lbNonGlobal.charsCaptured).toBe(3);
        expect(lbNonGlobal.charsAdded).toBe(3);
        expect(lbNonGlobal.charsRemoved).toBe(3);
        expect(lbNonGlobal.highlightedOutput).toBe('foo MARK <mark class="red_hl">foo</mark> → <mark class="green_hl">bar</mark> foo');

        const lbGlobal = executeRegexScriptForDebugging({ findRegex: '/(?<=MARK[\\s\\S]*)foo/g', replaceString: 'bar' }, 'foo MARK foo foo');
        expect(lbGlobal.error).toBeNull();
        expect(lbGlobal.output).toBe('foo MARK bar bar');
        expect(lbGlobal.charsCaptured).toBe(6);
        expect(lbGlobal.charsAdded).toBe(6);
        expect(lbGlobal.charsRemoved).toBe(6);
        expect(lbGlobal.highlightedOutput).toBe('foo MARK <mark class="red_hl">foo</mark> → <mark class="green_hl">bar</mark> <mark class="red_hl">foo</mark> → <mark class="green_hl">bar</mark>');
    });

    test('buildReplacementHtml handles tokens, missing optional groups, trimStrings, and HTML escaping', () => {
        const match = ['<x>', '<y>', undefined];
        match.groups = { tag: '<b>' };
        const html = buildReplacementHtml(match, '[$1|$2|$<tag>|{{match}}]', ['x']);
        expect(html).toBe(
            '<mark class="green_hl">[</mark>'
            + '<mark class="yellow_hl">&lt;y&gt;</mark>'
            + '<mark class="green_hl">|</mark>'
            + '<mark class="green_hl">|</mark>'
            + '<mark class="yellow_hl">&lt;b&gt;</mark>'
            + '<mark class="green_hl">|</mark>'
            + '<mark class="yellow_hl">&lt;&gt;</mark>'
            + '<mark class="green_hl">]</mark>',
        );
    });
});
