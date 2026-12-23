import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';
import vm from 'node:vm';
import { parse } from 'acorn';
import { createLifecycleScope } from '../public/scripts/extensions/quick-image-gen/lib/lifecycle.js';

const directory = new URL('../public/scripts/extensions/quick-image-gen/', import.meta.url);
const source = readFileSync(new URL('index.js', directory), 'utf8');
const installStart = source.indexOf('function installLifecycleCleanup() {');
const teardownStart = source.indexOf('export function teardownQuickImageGen() {');
const installation = source.slice(installStart, source.indexOf('function renderOpenGallery()', installStart));
// The popup, gallery and generation cleanup has its own suites; only the lifecycle tail of the teardown runs here.
const teardownTail = source.slice(source.indexOf('    const lifecycle = pageLifecycleScope;', teardownStart), installStart).replace(/\}\s*$/, '');

// The real installation and the real lifecycle scope, run against a window that notes every listener.
function harness() {
    const page = new EventTarget();
    const added = [];
    const removed = [];
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    page.addEventListener = (type, ...rest) => { added.push(type); return add.call(page, type, ...rest); };
    page.removeEventListener = (type, ...rest) => { removed.push(type); return remove.call(page, type, ...rest); };
    const teardowns = [];
    const draftSaves = [];
    const context = {
        window: page, document: new EventTarget(), teardowns,
        createLifecycleScope, bindImageInputRefreshPage: () => {}, refreshPromptImageEffectiveStateSoon: () => {},
        lifecycleCleanupInstalled: false, pageLifecycleScope: null,
        sandboxController: { flushDraft: () => draftSaves.push('saved') },
    };
    vm.createContext(context);
    vm.runInContext(installation, context);
    vm.runInContext(`function teardownQuickImageGen() {\n    teardowns.push('teardown');\n${teardownTail}}`, context);
    return { context, page, added, removed, teardowns, draftSaves };
}

function pagehide(persisted) {
    // Node's Event does not carry the flag the browser sets.
    const event = new Event('pagehide');
    Object.defineProperty(event, 'persisted', { value: persisted });
    return event;
}

describe('Quick Image Gen page lifecycle', () => {
    test('the Sandbox draft is saved when the page is hidden or left, even if the page is kept', () => {
        const h = harness();
        h.context.installLifecycleCleanup();
        h.context.document.visibilityState = 'visible';
        h.context.document.dispatchEvent(new Event('visibilitychange'));
        expect(h.draftSaves).toHaveLength(0);
        h.context.document.visibilityState = 'hidden';
        h.context.document.dispatchEvent(new Event('visibilitychange'));
        expect(h.draftSaves).toHaveLength(1);
        h.page.dispatchEvent(pagehide(true));
        expect(h.draftSaves).toHaveLength(2);
        expect(h.teardowns).toEqual([]);
    });

    test('listens for "pagehide" alone and tears down once when the page is really left', () => {
        const h = harness();
        h.context.installLifecycleCleanup();
        expect(h.added.filter(type => /unload/.test(type))).toEqual([]);
        expect(h.added).toContain('pagehide');

        // A page kept in the back/forward cache stays alive.
        h.page.dispatchEvent(pagehide(true));
        expect(h.teardowns).toEqual([]);
        expect(h.context.pageLifecycleScope.disposed).toBe(false);

        h.page.dispatchEvent(pagehide(false));
        expect(h.teardowns).toEqual(['teardown']);
        expect(h.removed).toEqual(['pagehide']);
        expect(h.context.pageLifecycleScope).toBeNull();
        expect(h.context.lifecycleCleanupInstalled).toBe(false);

        // The listener left with the scope, so a repeated event changes nothing.
        h.page.dispatchEvent(pagehide(false));
        expect(h.teardowns).toEqual(['teardown']);
    });

    test('installs one page listener however often it is asked to', () => {
        const h = harness();
        h.context.installLifecycleCleanup();
        h.context.installLifecycleCleanup();
        expect(h.added).toEqual(['pagehide']);
    });
});

// Chromium blocks "unload" listeners and logs a permissions policy violation for each one. Scripts are parsed rather
// than searched as text, so a comment or a string holding "/*" or "//" cannot hide a registration.
function unloadHandlers(code) {
    const found = [];
    const visit = (node) => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'Literal' && /^(?:before)?unload$/.test(node.value ?? '')) found.push(`'${node.value}'`);
        if (node.type === 'MemberExpression' && /^on(?:before)?unload$/.test(node.property?.name ?? node.property?.value ?? '')) found.push(node.property.name ?? node.property.value);
        for (const [key, value] of Object.entries(node)) {
            if (key === 'type') continue;
            if (Array.isArray(value)) value.forEach(child => visit(child));
            else if (value && typeof value === 'object') visit(value);
        }
    };
    visit(parse(code, { ecmaVersion: 'latest', sourceType: 'module' }));
    return found;
}

describe('Quick Image Gen scripts register no unload handler', () => {
    const scripts = readdirSync(directory, { recursive: true }).filter(name => name.endsWith('.js'));

    test.each(scripts)('%s', (name) => {
        expect(unloadHandlers(readFileSync(new URL(name, directory), 'utf8'))).toEqual([]);
    });

    test('the search itself notices an unload handler', () => {
        const handlers = [
            'scope.listen(window, "unload", teardown); // a trailing comment',
            // A text search that drops comments would cut these lines at the "https://" and the "/*" first.
            'const url = "https://example.test/"; window.addEventListener("unload", () => {});',
            'const pattern = "/*"; window.addEventListener("beforeunload", () => {});',
            'window.onunload = () => {};',
        ];
        for (const code of handlers) expect(unloadHandlers(code).length).toBeGreaterThan(0);
        expect(unloadHandlers('window.addEventListener("pagehide", () => {}); const note = "the page unloaded";')).toEqual([]);
    });
});
