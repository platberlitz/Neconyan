import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createNotifier } from '../public/scripts/extensions/quick-image-gen/lib/notifications.js';
import { providerError } from '../public/scripts/extensions/quick-image-gen/lib/provider-error.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';

// The stand-in follows i18n.js: an exact lookup, and English when the dictionary is empty.
const dictionary = new Map();
const i18n = {
    translate: (text, key = null) => dictionary.get(key || text) ?? text,
    t: (strings, ...values) => formatLocaleSlots(i18n.translate(strings.reduce((key, part, index) => `${key}\${${index - 1}}${part}`)), ...values),
    localizeMessage: text => i18n.translate(String(text ?? '')),
    getCurrentLocale: () => (dictionary.size ? 'de-de' : 'en'),
};
await jest.unstable_mockModule('../public/scripts/i18n.js', () => i18n);
const { shownError } = await import('../public/scripts/shown-error.js');

// Quick Image Gen is too large to load, so the failure paths are cut out of its source as they
// stand and run against stand-ins for the helpers around them.
const source = fs.readFileSync(new URL('../public/scripts/extensions/quick-image-gen/index.js', import.meta.url), 'utf8');
const syntax = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
const cutFunction = name => {
    const found = syntax.body.find(row => row.id?.name === name);
    if (!found) throw new Error(`missing ${name}`);
    return source.slice(found.start, found.end);
};

function failureHost(overrides = {}) {
    const clock = { now: 0 };
    const toastr = { warning: jest.fn(), error: jest.fn(), info: jest.fn(), success: jest.fn() };
    const console = { log: jest.fn(), warn: jest.fn() };
    const context = {
        console,
        logs: { append: message => ({ message }) },
        debugLoggingEnabled: false,
        qigToast: null,
        showStatus: jest.fn(),
        getAbortError: () => Object.assign(new Error('Cancelled'), { name: 'AbortError' }),
        getContext: () => ({}),
        resolveLLMPromptProfileContext: () => ({}),
        isSceneTranscriptPrompt: () => false,
        buildSceneDescriptionInstruction: () => 'Describe the scene.',
        appendWorldInfoToRequest: text => text,
        shouldReviewPrompt: () => false,
        callOverrideLLM: jest.fn(),
        callInternalStandaloneLLM: jest.fn(async () => { throw new TypeError('Failed to fetch'); }),
        logLLMHelperResponseMeta: () => undefined,
        cleanSceneDescriptionText: text => text,
        buildLLMEmptyPromptWarning: () => '',
        setImageAsBackground: jest.fn(async () => { throw new TypeError('Failed to fetch'); }),
        assertGenerationCanCommit: () => undefined,
        t: i18n.t,
        translate: i18n.translate,
        shownError,
        formatLocaleSlots,
        ...overrides,
    };
    context.log = message => context.writeLog(message);
    vm.createContext(context);
    vm.runInContext([
        cutFunction('writeLog'),
        cutFunction('warnLog'),
        cutFunction('debugLog'),
        cutFunction('qigErrorText'),
        cutFunction('generateSceneDescription'),
        cutFunction('maybeAutoSetBackground'),
        'globalThis.writeLog = writeLog;',
    ].join('\n'), context);
    context.qigToast = createNotifier({ getToastr: () => toastr, log: context.log, now: () => clock.now });
    return { context, toastr, console, clock };
}

beforeEach(() => { dictionary.clear(); });

describe('Quick Image Gen failure notices', () => {
    test('in a translated page the notice is translated whole and marked, while the log and the throttle key stay English', async () => {
        dictionary.set('Auto background failed: ${0}', 'Hintergrund fehlgeschlagen: ${0}');
        dictionary.set('The server could not be reached.', 'Der Server ist nicht erreichbar.');
        dictionary.set('scoped.qig.provider_error', 'Fehler ${1} von ${0}: ${2}');
        const { context, toastr, console } = failureHost();
        const attr = jest.fn();
        toastr.warning.mockReturnValue({ find: () => ({ attr }) });
        const settings = { autoSetBackground: true, backgroundMode: 'chat' };

        await context.maybeAutoSetBackground([{ url: '/a.png' }], settings);
        context.setImageAsBackground.mockRejectedValueOnce(providerError('Stability', 401, 'Invalid key'));
        await context.maybeAutoSetBackground([{ url: '/b.png' }], settings);

        expect(toastr.warning.mock.calls.map(call => call[0])).toEqual([
            'Hintergrund fehlgeschlagen: Der Server ist nicht erreichbar.',
            'Hintergrund fehlgeschlagen: Fehler 401 von Stability: Invalid key',
        ]);
        expect(attr).toHaveBeenCalledTimes(2);
        expect(attr).toHaveBeenCalledWith('data-i18n-ignore', '');
        expect(console.warn).toHaveBeenCalledWith('[QIG]', 'Auto background failed: Failed to fetch');
        expect(console.warn).toHaveBeenCalledWith('[QIG]', 'Auto background failed: Stability error 401: Invalid key');
    });

    test('a background that cannot be set is shown once per burst and logged as a warning', async () => {
        const { context, toastr, console, clock } = failureHost();
        const settings = { autoSetBackground: true, backgroundMode: 'chat' };

        await context.maybeAutoSetBackground([{ url: '/a.png' }], settings);
        await context.maybeAutoSetBackground([{ url: '/b.png' }], settings);

        expect(toastr.warning).toHaveBeenCalledTimes(1);
        expect(toastr.warning.mock.calls[0][0]).toBe('Auto background failed: Failed to fetch');
        expect(console.warn).toHaveBeenCalledTimes(2);
        expect(console.warn).toHaveBeenCalledWith('[QIG]', 'Auto background failed: Failed to fetch');
        expect(console.log).not.toHaveBeenCalledWith('[QIG]', expect.stringContaining('failed'));

        context.setImageAsBackground.mockRejectedValueOnce(new Error('The image is too large.'));
        await context.maybeAutoSetBackground([{ url: '/c.png' }], settings);
        expect(toastr.warning).toHaveBeenCalledTimes(2);

        clock.now += 5000;
        await context.maybeAutoSetBackground([{ url: '/d.png' }], settings);
        expect(toastr.warning).toHaveBeenCalledTimes(3);
    });

    test('a scene description that cannot reach the model is shown once and still falls back', async () => {
        const { context, toastr, console } = failureHost();

        await expect(context.generateSceneDescription({}, 'A quiet harbour.', null)).resolves.toBe('');
        await expect(context.generateSceneDescription({}, 'A quiet harbour.', null)).resolves.toBe('');

        expect(toastr.warning).toHaveBeenCalledTimes(1);
        expect(toastr.warning.mock.calls[0][0]).toBe('Scene description failed: Failed to fetch');
        expect(console.warn).toHaveBeenCalledWith('[QIG]', 'Scene description failed: Failed to fetch');
    });

    test('a cancelled scene description is not reported as a failure', async () => {
        const abort = Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        const { context, toastr, console } = failureHost({ callInternalStandaloneLLM: jest.fn(async () => { throw abort; }) });

        await expect(context.generateSceneDescription({}, 'A quiet harbour.', null)).rejects.toBe(abort);

        expect(toastr.warning).not.toHaveBeenCalled();
        expect(console.warn).not.toHaveBeenCalled();
    });

    // These two sit inside functions too large to run here, so their source is checked instead.
    test.each([
        ['generateLLMPrompt', 'qigToast.warning(t`LLM prompt failed: ${qigErrorText(e)}`', 'llm-prompt-failed', 'warnLog(`LLM prompt failed: '],
        ['generateImage', 'qigToast.error(`${t`Generation failed:`} ${qigErrorText(e)}`', 'generation-failed', 'warnLog(`Error: '],
    ])('%s throttles its failure notice and logs it as a warning', (name, toast, key, warning) => {
        const body = cutFunction(name);
        const notice = body.slice(body.indexOf(toast), body.indexOf('});', body.indexOf(toast)));
        expect(notice).toContain(`throttleKey: \`${key}:\${e.message}\``);
        expect(notice).toContain('finalText: true');
        expect(body).toContain(warning);
        expect(body).not.toContain(` ${warning.replace('warnLog', 'log')}`);
    });
});
