import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const read = file => readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
const STORY_BODY_CLASS = /\.sbstory(?![-\w])|['"`]sbstory['"`]/g;

// Host layouts step aside for a mode that draws its own chat surface through one class the shell sets,
// so they never need to know which mode that is.
const HOST_FILES = [
    'css/neconyan.css',
    'css/neconyan-calico.css',
    'css/neconyan-chat-styles.css',
    'css/neconyan-theme.css',
    'css/neconyan-paper-theme.css',
    'css/neconyan-tabs.css',
    'css/desktop-response-controls.css',
    'scripts/echo-message-layout.js',
    'scripts/desktop-response-controls.js',
    'scripts/tool-reply-view.js',
    'scripts/bubbles-bottom-boundary.js',
    'scripts/neconyan-message-sleepers.js',
    'scripts/extensions/expressions/index.js',
];

describe('host chat layouts and modes that own the chat surface', () => {
    test.each(HOST_FILES)('%s never names the Story Mode body class', file => {
        expect(read(file).match(STORY_BODY_CLASS)).toBeNull();
    });

    test('the phone shell names it only for tap-to-edit message buttons', () => {
        const lines = read('css/neconyan-mobile-shell.css').split('\n').filter(line => line.match(STORY_BODY_CLASS));
        expect(lines.map(line => line.trim())).toEqual([
            'body.neconyan.sbstory #chat .mes:not(.smallSysMes) .ch_name:not(:has(:focus-visible)) .mes_buttons {',
            'body.neconyan.sbstory #chat .mes:not(.smallSysMes) .ch_name:has(:focus-visible) {',
        ]);
    });

    test('the shell sets the class from mode lifecycles, not from a mode name', () => {
        const tabs = read('scripts/neconyan-tabs.js');
        const sync = tabs.slice(tabs.indexOf('function syncNeconyanOwnedSurface()'), tabs.indexOf('function getNeconyanModeLifecycle('));
        expect(sync).toContain('lifecycle?.ownsSurface === true && lifecycle.isPresented?.() === true');
        expect(sync).toContain('document.body.classList.toggle(NECONYAN_OWN_SURFACE_CLASS, owned)');
        expect(sync).toContain('window.addEventListener(\'neconyan:story-state-changed\', syncNeconyanOwnedSurface)');
        expect(tabs).toContain('const NECONYAN_OWN_SURFACE_CLASS = \'neco-own-surface\';');
        expect(tabs).toMatch(/function syncNeconyanModeControls\(\) \{\n {4}syncNeconyanOwnedSurface\(\);/);
        expect(tabs).toContain('globalThis.NeconyanModeLifecycle?.story?.isPresented?.()');
    });

    test('both Story Mode lifecycles declare the surface they own', () => {
        const entry = read('scripts/extensions/third-party/Neconyan-Story-Mode/index.js');
        const main = read('scripts/extensions/third-party/Neconyan-Story-Mode/src/main.js');
        expect(entry).toContain('ownsSurface: true,');
        expect(entry).toContain('isPresented: () => Boolean(main?.isPresented()),');
        expect(main).toMatch(/ownsSurface: true,\n {8}isPresented,/);
        expect(main).toContain('export function isPresented() {\n    return active && (presented || starting);\n}');
    });

    test('the start panel owns the surface too, and the shell opens Story Mode through the lifecycle', () => {
        const entry = read('scripts/extensions/third-party/Neconyan-Story-Mode/index.js');
        const main = read('scripts/extensions/third-party/Neconyan-Story-Mode/src/main.js');
        const tabs = read('scripts/neconyan-tabs.js');
        expect(entry).toContain('open: async (options) => (await loadMain())?.open(options) ?? false,');
        expect(entry).toContain('isStarting: () => Boolean(main?.isStarting()),');
        expect(main).toMatch(/modeLifecycle = \{\n {8}open,/);
        expect(main).toContain('export function isStarting() {\n    return active && starting;\n}');
        expect(tabs).toContain('closeActiveNeconyanMode(targetMode, expectedContext, { presentationOnly: true })');
        expect(tabs).not.toContain('Open or start a chat before using Story Mode.');
    });
});
