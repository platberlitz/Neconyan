import { describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
    countPendingExtensionChanges,
    getExtensionManagerDescription,
    getExtensionManagerGroup,
    getExtensionManagerKey,
    matchesExtensionManagerFilter,
    normaliseExtensionSearchText,
    syncExtensionToggleState,
} from '../public/scripts/extensions-manager.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..');
const read = file => fs.readFileSync(path.join(repoRoot, file), 'utf8');

function createClassList(initial = []) {
    const classes = new Set(initial);
    return {
        contains: name => classes.has(name),
        toggle: (name, force) => {
            const next = force === undefined ? !classes.has(name) : Boolean(force);
            if (next) classes.add(name); else classes.delete(name);
            return next;
        },
    };
}

function createToggleFixture(checked) {
    const nameWrapper = { classList: createClassList([checked ? 'extension_enabled' : 'extension_disabled']) };
    const stateLabel = { textContent: checked ? 'On' : 'Off' };
    const row = { dataset: { enabled: String(checked) }, querySelector: () => nameWrapper };
    const label = { querySelector: () => stateLabel };
    const input = {
        checked,
        classList: createClassList([checked ? 'toggle_disable' : 'toggle_enable']),
        closest: selector => (selector === '.extension_block' ? row : selector === '.extension_toggle' ? label : null),
    };
    return { input, row, nameWrapper, stateLabel };
}

describe('extensions manager helpers', () => {
    test('groups extensions into Neconyan tools, built-in features and installed by you', () => {
        expect(getExtensionManagerGroup('native')).toBe('neconyan');
        expect(getExtensionManagerGroup('local')).toBe('installed');
        expect(getExtensionManagerGroup('global')).toBe('installed');
        expect(getExtensionManagerGroup('core')).toBe('builtin');
        expect(getExtensionManagerGroup('system')).toBe('builtin');
        expect(getExtensionManagerGroup('bundled')).toBe('builtin');
    });

    test('keys extensions by folder name', () => {
        expect(getExtensionManagerKey('third-party/Neconyan-Deep-Swipe')).toBe('neconyan-deep-swipe');
        expect(getExtensionManagerKey('vectors')).toBe('vectors');
        expect(getExtensionManagerKey('')).toBe('');
    });

    test('prefers the manifest description and falls back to a plain built-in line', () => {
        expect(getExtensionManagerDescription('vectors', { description: '  Own words  ' })).toBe('Own words');
        for (const name of ['vectors', 'attachments', 'quick-reply', 'input-history', 'third-party/Neconyan-Deep-Swipe']) {
            const description = getExtensionManagerDescription(name, {});
            expect(description.length).toBeGreaterThan(10);
            expect(description).not.toMatch(/\u2014/);
        }
        expect(getExtensionManagerDescription('third-party/someone-else', {})).toBe('');
    });

    test('search ignores case and accents and needs every word', () => {
        expect(normaliseExtensionSearchText('  Café   TOOLS ')).toBe('cafe tools');
        const row = { searchText: 'Data Bank (Chat Attachments) Lets you attach files', enabled: true };
        expect(matchesExtensionManagerFilter(row, { query: 'data files' })).toBe(true);
        expect(matchesExtensionManagerFilter(row, { query: 'data swipe' })).toBe(false);
        expect(matchesExtensionManagerFilter(row, { query: '' })).toBe(true);
    });

    test('the On and Off filters follow the row state', () => {
        const on = { searchText: 'Meower', enabled: true };
        const off = { searchText: 'Meower', enabled: false };
        expect(matchesExtensionManagerFilter(on, { state: 'on' })).toBe(true);
        expect(matchesExtensionManagerFilter(off, { state: 'on' })).toBe(false);
        expect(matchesExtensionManagerFilter(off, { state: 'off' })).toBe(true);
        expect(matchesExtensionManagerFilter(on, { state: 'off' })).toBe(false);
        expect(matchesExtensionManagerFilter(off, { state: 'all' })).toBe(true);
    });

    test('counts only switches that moved away from their starting state', () => {
        expect(countPendingExtensionChanges([
            { initial: true, checked: true },
            { initial: true, checked: false },
            { initial: false, checked: true },
            { initial: false, checked: false },
        ])).toBe(2);
        expect(countPendingExtensionChanges([])).toBe(0);
    });

    test('syncing a switch flips the legacy classes, row state and visible label every time', () => {
        const { input, row, nameWrapper, stateLabel } = createToggleFixture(true);
        const labels = { on: 'On', off: 'Off' };

        input.checked = false;
        syncExtensionToggleState(input, labels);
        expect(input.classList.contains('toggle_enable')).toBe(true);
        expect(input.classList.contains('toggle_disable')).toBe(false);
        expect(row.dataset.enabled).toBe('false');
        expect(nameWrapper.classList.contains('extension_disabled')).toBe(true);
        expect(stateLabel.textContent).toBe('Off');

        input.checked = true;
        syncExtensionToggleState(input, labels);
        expect(input.classList.contains('toggle_disable')).toBe(true);
        expect(input.classList.contains('toggle_enable')).toBe(false);
        expect(row.dataset.enabled).toBe('true');
        expect(nameWrapper.classList.contains('extension_enabled')).toBe(true);
        expect(stateLabel.textContent).toBe('On');
    });
});

describe('extensions manager wiring', () => {
    const extensionsSource = read('public/scripts/extensions.js');

    test('switches are handled by one change listener that reads the checked state', () => {
        expect(extensionsSource).toMatch(/\.on\('change', '\.extensions_info \.extension_block \.extension_toggle input:not\(\.extension_missing\)', onExtensionToggleChange\)/);
        expect(extensionsSource).not.toMatch(/\.extension_block \.toggle_disable', onDisableExtensionClick/);
        expect(extensionsSource).not.toMatch(/\.extension_block \.toggle_enable', onEnableExtensionClick/);
        expect(extensionsSource).toMatch(/function onExtensionToggleChange\(\)[\s\S]*?this\.checked/);
    });

    test('the window loads its own stylesheet, in step with the Extensions page', () => {
        const match = extensionsSource.match(/EXTENSIONS_PANEL_STYLESHEET = '([^']+)'/);
        expect(match).not.toBeNull();
        expect(extensionsSource).toMatch(/async function showExtensionsDetails\(\)\s*\{[\s\S]{0,1200}loadStylesheetAsync\(EXTENSIONS_PANEL_STYLESHEET/);
        expect(read('public/scripts/neconyan-tabs.js')).toContain(`href: '${match[1]}'`);
    });

    test('the switch keeps a reduced-motion guard', () => {
        const css = read('public/css/extensions-panel.css');
        expect(css).toMatch(/\.nn-ext-manager \.extension_toggle input[^{]*\{[^}]*transition:/);
        expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.nn-ext-manager[\s\S]*?transition: none/);
    });

    test('selected states follow the secondary accent', () => {
        const css = read('public/css/extensions-panel.css');
        expect(css).toMatch(/\.nn-ext-manager \{[^}]*--nn-ext-select: var\(--neco-accent-secondary,/);
        expect(css).toMatch(/\.nn-ext-filter\[aria-pressed="true"\] \{[^}]*var\(--nn-ext-select\)/);
        expect(css).toMatch(/\.extension_toggle input\[type="checkbox"\]:checked \{[^}]*background: var\(--nn-ext-select\)/);
        expect(css).toMatch(/\.extension_block\[data-enabled="true"\] \{[^}]*var\(--nn-ext-select\)/);
    });
});

describe('reinstalling a third-party extension', () => {
    const source = read('public/scripts/extensions.js');
    const lift = name => source.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'))[1];

    function createHost({ answers, confirm = 1, type = 'local', busy = false }) {
        const icon = { addClass() {}, removeClass() {}, hasClass: () => busy };
        const requests = [];
        const context = vm.createContext({
            manifests: { 'third-party/Fixture': {} },
            extensionTypes: { 'third-party/Fixture': type },
            resolveExtensionName: name => name,
            $: () => ({ data: () => '/Fixture', find: () => icon }),
            isAdmin: () => false, escapeHtml: value => value.replace(/&/g, '&amp;'), localizeMessage: value => value,
            t: (strings, ...values) => String.raw({ raw: strings }, ...values),
            toastr: { error: jest.fn(), info: jest.fn(), success: jest.fn() },
            POPUP_TYPE: { CONFIRM: 1 }, POPUP_RESULT: { AFFIRMATIVE: 1 },
            callGenericPopup: jest.fn(async () => confirm),
            callExtensionHook: jest.fn(async () => {}), saveSettings: jest.fn(async () => {}),
            delay: () => new Promise(() => {}), getRequestHeaders: () => ({}), console: { error() {} },
            fetch: async (url, { body }) => {
                requests.push([url, JSON.parse(body)]);
                const answer = answers[requests.length - 1];
                return { ok: typeof answer !== 'string', text: async () => answer, json: async () => answer };
            },
        });
        vm.runInContext(['getFullExtensionName', 'getExtensionType', 'onReinstallClick'].map(lift).join('\n'), context);
        return { context, requests };
    }
    const found = { remoteUrl: 'https://example.invalid/Fixture.git?a&b', branch: 'v1' };

    test('names what it will download, then replaces it and keeps the settings', async () => {
        const { context, requests } = createHost({ answers: [found, found] });
        await context.onReinstallClick();
        expect(context.callGenericPopup.mock.calls[0][0]).toContain('Fixture from https://example.invalid/Fixture.git?a&amp;b (v1).');
        expect(requests).toEqual([
            ['/api/extensions/reinstall', { extensionName: 'Fixture', global: false, check: true }],
            ['/api/extensions/reinstall', { extensionName: 'Fixture', global: false, check: false }],
        ]);
        // The delete hook may clear the extension's settings.
        expect(context.callExtensionHook.mock.calls).toEqual([['third-party/Fixture', 'update']]);
        expect(context.saveSettings).toHaveBeenCalledTimes(1);
        expect(context.toastr.error).not.toHaveBeenCalled();
        expect(context.toastr.success).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['the check refuses', { answers: ['The reason.'] }, 1, 0, 'Could not reinstall Fixture: The reason.'],
        ['the question is cancelled', { answers: [found, found], confirm: 0 }, 1, 1, undefined],
        ['the download fails', { answers: [found, 'The reason.'] }, 2, 1, 'Could not reinstall Fixture: The reason.'],
        ['a reinstall is already running', { answers: [found, found], busy: true }, 0, 0, undefined],
        ['it is installed for everyone and the person is not an admin', { answers: [found, found], type: 'global' }, 0, 0, 'You don\'t have permission to reinstall global extensions.'],
    ])('runs no hook and says why when %s', async (_name, options, requestCount, questions, message) => {
        const { context, requests } = createHost(options);
        await context.onReinstallClick();
        expect(requests).toHaveLength(requestCount);
        expect(context.callGenericPopup).toHaveBeenCalledTimes(questions);
        expect(context.toastr.error.mock.calls[0]?.[0]).toBe(message);
        expect(context.callExtensionHook).not.toHaveBeenCalled();
        expect(context.toastr.success).not.toHaveBeenCalled();
    });
});

describe('getExtensionType and deleteExtension bare-name resolution', () => {
    const source = read('public/scripts/extensions.js');
    const lift = name => source.match(new RegExp(`^(?:export )?((?:async )?function ${name}\\([\\s\\S]*?^})`, 'm'))[1];

    function createHost({ extensionTypes = {}, manifests = {} } = {}) {
        const requests = [];
        const context = vm.createContext({
            manifests,
            extensionTypes,
            resolveExtensionName: name => {
                const candidate = String(name || '');
                const bare = candidate.startsWith('/') ? candidate.slice(1) : candidate;
                const lower = candidate.toLowerCase();
                const lowerThirdParty = `third-party/${bare}`.toLowerCase();
                return Object.keys(manifests).find(key => {
                    const keyLower = key.toLowerCase();
                    return keyLower === lower || keyLower === lowerThirdParty;
                }) ?? name;
            },
            callExtensionHook: jest.fn(async () => {}),
            getRequestHeaders: () => ({}),
            saveSettings: jest.fn(async () => {}),
            toastr: { error: jest.fn(), success: jest.fn() },
            t: (strings, ...values) => String.raw({ raw: strings }, ...values),
            delay: () => new Promise(() => {}),
            location: { reload: jest.fn() },
            console: { error() {} },
            fetch: async (url, { body }) => {
                requests.push([url, JSON.parse(body)]);
                return { ok: true };
            },
        });
        vm.runInContext(['getFullExtensionName', 'getExtensionType', 'deleteExtension'].map(lift).join('\n'), context);
        return { context, requests };
    }

    test('resolves exact, leading-slash, and bare extension keys', () => {
        const { context } = createHost({
            extensionTypes: {
                'third-party/Foo': 'local',
                memory: 'system',
                'neconyan-debugger': 'native',
            },
        });
        expect(context.getExtensionType('third-party/Foo')).toBe('local');
        expect(context.getExtensionType('/Foo')).toBe('local');
        expect(context.getExtensionType('Foo')).toBe('local');
        expect(context.getExtensionType('memory')).toBe('system');
        expect(context.getExtensionType('neconyan-debugger')).toBe('native');
    });

    test('prefers an exact key over a third-party/<name> key', () => {
        const { context } = createHost({
            extensionTypes: {
                Foo: 'system',
                'third-party/Foo': 'local',
            },
        });
        expect(context.getExtensionType('Foo')).toBe('system');
        expect(context.getExtensionType('/Foo')).toBe('local');
    });

    test('prevents suffix collisions on bare and leading-slash names', () => {
        const { context: onlySuffix } = createHost({
            extensionTypes: { 'third-party/BarFoo': 'global' },
        });
        expect(onlySuffix.getExtensionType('Foo')).toBe('');
        expect(onlySuffix.getExtensionType('/Foo')).toBe('');

        const { context: both } = createHost({
            extensionTypes: {
                'third-party/BarFoo': 'global',
                'third-party/Foo': 'local',
            },
        });
        expect(both.getExtensionType('Foo')).toBe('local');
        expect(both.getExtensionType('/Foo')).toBe('local');
    });

    test.each(['', '/', '//Foo', 'Foo/', 'third-party/', 'sub/Foo', null, undefined])(
        'returns empty string for invalid or boundary input %p',
        input => {
            const { context } = createHost({
                extensionTypes: {
                    'third-party/Foo': 'global',
                    'third-party/sub/Foo': 'local',
                },
            });
            expect(context.getExtensionType(input)).toBe('');
        },
    );

    test('deleteExtension does not inherit global from a suffix-colliding extension', async () => {
        const { context: withLocal, requests: localRequests } = createHost({
            extensionTypes: {
                'third-party/BarFoo': 'global',
                'third-party/Foo': 'local',
            },
        });
        await expect(withLocal.deleteExtension('Foo')).resolves.toBe(true);
        expect(localRequests).toEqual([
            ['/api/extensions/delete', { extensionName: 'Foo', global: false }],
        ]);

        const { context: withoutFoo, requests: absentRequests } = createHost({
            extensionTypes: { 'third-party/BarFoo': 'global' },
        });
        await expect(withoutFoo.deleteExtension('Foo')).resolves.toBe(true);
        expect(absentRequests).toEqual([
            ['/api/extensions/delete', { extensionName: 'Foo', global: false }],
        ]);
    });

    test.each(['/Foo', 'third-party/Foo', 'foo'])(
        'deleteExtension resolves %s to third-party/Foo and preserves global: true',
        async input => {
            const { context, requests } = createHost({
                manifests: { 'third-party/Foo': {} },
                extensionTypes: { 'third-party/Foo': 'global' },
            });
            await expect(context.deleteExtension(input)).resolves.toBe(true);
            expect(requests).toEqual([
                ['/api/extensions/delete', { extensionName: 'Foo', global: true }],
            ]);
        },
    );
});
