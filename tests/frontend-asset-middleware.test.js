import { describe, expect, jest, test } from '@jest/globals';

import { getPublicAssetStamp } from '../src/frontend-assets.js';
import { redirectLegacyFrontendAsset, setPublicAssetHeaders } from '../src/middleware/frontend-assets.js';

function getHeadersFor(requestPath, { query = {}, stat } = {}) {
    const headers = new Map();

    setPublicAssetHeaders({
        req: { query },
        setHeader: (name, value) => headers.set(name, value),
    }, requestPath, stat);

    return headers;
}

function getCacheControlFor(requestPath, options) {
    return getHeadersFor(requestPath, options).get('Cache-Control');
}

describe('frontend asset fallback headers', () => {
    test('redirects known native aliases without hijacking similarly named personal extensions', () => {
        for (const [source, target] of [
            ['third-party/Neconyan-MacroEnhanced/index.js', 'third-party/MacroEnhanced/index.js'],
            ['third-party/BunnyPresetTools/content.js', 'third-party/Neconyan-Preset-Tools/content.js'],
            ['third-party/Neconyan-Debugger/src/ui.js', 'neconyan-debugger/src/ui.js'],
        ]) {
            const redirect = jest.fn();
            const next = jest.fn();
            const pathname = `/scripts/extensions/${source}`;
            redirectLegacyFrontendAsset({ method: 'GET', path: pathname, url: `${pathname}?v=old` }, { redirect }, next);
            expect(redirect).toHaveBeenCalledWith(307, `/scripts/extensions/${target}?v=old`);
            expect(next).not.toHaveBeenCalled();
        }
        for (const pathname of [
            '/scripts/extensions/third-party/Neconyan-CustomTool/index.js',
            '/scripts/extensions/third-party/BunnyPresetToolsCustom/content.js',
            '/scripts/neconyan-personal.js',
            '/css/neconyan-personal.css',
            '/scripts/neconyan-tabs.js',
            '/scripts/neconyan-conversation/index.js',
        ]) {
            const redirect = jest.fn();
            const next = jest.fn();
            redirectLegacyFrontendAsset({ method: 'GET', path: pathname, url: pathname }, { redirect }, next);
            expect(redirect).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalledTimes(1);
        }
    });

    test('keeps html, json, and maps revalidating', () => {
        expect(getCacheControlFor('/index.html')).toBe('no-cache');
        expect(getCacheControlFor('/login.html')).toBe('no-cache');
        expect(getCacheControlFor('/manifest.json')).toBe('no-cache');
        expect(getCacheControlFor('/script.js.map')).toBe('no-cache');
    });

    test.each([
        ['/locales/pt-pt.json', '/locales/pt-br.json'],
        ['/locales/neconyan/pt-pt.json', '/locales/neconyan/pt-br.json'],
    ])('redirects the exact legacy dictionary %s and preserves its query', (path, target) => {
        for (const [method, query] of [['GET', '?v=old&other=%2B'], ['HEAD', '']]) {
            const response = { redirect: jest.fn(), setHeader: jest.fn() };
            const next = jest.fn();
            redirectLegacyFrontendAsset({ method, path, url: path + query }, response, next);
            expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache');
            expect(response.redirect).toHaveBeenCalledWith(307, target + query);
            expect(next).not.toHaveBeenCalled();
        }
        for (const [method, pathname] of [
            ['POST', path],
            ['GET', target],
            ['GET', path.replace('pt-pt', 'PT-PT')],
            ['GET', path + '/'],
            ['GET', path + '.map'],
            ['GET', '/' + path],
        ]) {
            const response = { redirect: jest.fn(), setHeader: jest.fn() };
            const next = jest.fn();
            redirectLegacyFrontendAsset({ method, path: pathname, url: pathname }, response, next);
            expect(response.setHeader).not.toHaveBeenCalled();
            expect(response.redirect).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalledTimes(1);
        }
    });

    test('revalidates public JavaScript modules for every browser', () => {
        expect(getCacheControlFor('/script.js')).toBe('no-cache');
        expect(getCacheControlFor('/scripts/chat-render-lifecycle/render-window.js')).toBe('no-cache');
        expect(getCacheControlFor('/scripts/bootstrap.mjs')).toBe('no-cache');
    });

    test('caches a script only under its own file label', () => {
        const stat = { isFile: () => true, size: 1234, mtimeMs: 1_700_000_000_000 };
        const stamp = getPublicAssetStamp(stat);
        expect(getCacheControlFor('/script.js', { query: { v: stamp }, stat }))
            .toContain('immutable');
        expect(getCacheControlFor('/script.js', { query: { v: 'old-label' }, stat })).toBe('no-cache');
        expect(getCacheControlFor('/script.js', { stat })).toBe('no-cache');
    });

    test('caches a template only under its own file label', () => {
        const stat = { isFile: () => true, size: 1234, mtimeMs: 1_700_000_000_000 };
        const stamp = getPublicAssetStamp(stat);
        const template = '/scripts/extensions/quick-reply/html/settings.html';
        expect(getCacheControlFor(template, { query: { v: stamp }, stat })).toContain('immutable');
        expect(getCacheControlFor(template, { query: { v: '1.7.0' }, stat })).toBe('no-cache');
        expect(getCacheControlFor('/manifest.json', { query: { v: stamp }, stat })).toBe('no-cache');
    });

    test('revalidates unversioned stylesheets alongside their scripts', () => {
        expect(getCacheControlFor('/style.css')).toBe('no-cache');
        expect(getCacheControlFor('/scripts/extensions/in-chat-agents/style.css')).toBe('no-cache');
    });

    test('keeps static non-code fallback assets short-lived', () => {
        expect(getCacheControlFor('/img/logo.png')).toBe('public, max-age=3600');
    });

});
