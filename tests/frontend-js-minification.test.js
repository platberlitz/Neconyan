import vm from 'node:vm';

import { describe, expect, test } from '@jest/globals';

import { optimizeAsset, servesMinifiedCopy } from '../scripts/build-frontend-assets.js';

async function optimize(relativePath, source) {
    const warnings = [];
    const output = await optimizeAsset(
        `/virtual/${relativePath}`,
        relativePath,
        '.js',
        warnings,
        Buffer.from(source),
    );

    return { code: output.toString('utf8'), warnings };
}

describe('frontend JavaScript asset minification', () => {
    test('minifies a module with top-level await instead of skipping it', async () => {
        const { code, warnings } = await optimize(
            'scripts/extensions/third-party/sillytavern-character-colors/src/st-api.js',
            'const loaded = await Promise.resolve(\'ready\');\nexport { loaded };\n',
        );

        expect(warnings).toEqual([]);
        expect(code).toContain('await');

        const module = new vm.SourceTextModule(code);
        await module.link(() => {
            throw new Error('The fixture must not import anything.');
        });
        await module.evaluate();
        expect(module.namespace.loaded).toBe('ready');
    });

    test('keeps top-level globals from classic early boot scripts', async () => {
        const { code, warnings } = await optimize(
            'scripts/crash-diagnostics.js',
            'var neconyanBuildGlobal = 41;\nfunction readNeconyanBuildGlobal() { return neconyanBuildGlobal + 1; }\n',
        );

        expect(warnings).toEqual([]);

        const context = {};
        vm.runInNewContext(code, context);
        expect(context.neconyanBuildGlobal).toBe(41);
        expect(context.readNeconyanBuildGlobal()).toBe(42);
    });

    test('keeps the function and class names crash reports show', async () => {
        const { code } = await optimize(
            'scripts/example.js',
            'function run() { function readChat() { return 1; } class ChatError extends Error {} return [readChat.name, new ChatError().constructor.name]; }\n',
        );

        const context = {};
        vm.runInNewContext(code, context);
        expect([...context.run()]).toEqual(['readChat', 'ChatError']);
    });

    test('keeps licence notices and drops other comments', async () => {
        const { code } = await optimize('scripts/example.js', '/** @license MIT */\n// A note.\nvar example = 1;\n');

        expect(code).toContain('@license MIT');
        expect(code).not.toContain('A note');
    });

    test('serves small copies of app scripts and leaves bundled libraries alone', () => {
        for (const path of ['script.js', 'scripts/openai.js', 'scripts/extensions/tts/index.js', 'scripts/example.mjs']) {
            expect([path, servesMinifiedCopy(path)]).toEqual([path, true]);
        }
        for (const path of ['lib/jquery.js', 'scripts/extensions/tts/lib/kokoro.web.js', 'scripts/thing.min.js', 'style.css', 'index.html']) {
            expect([path, servesMinifiedCopy(path)]).toEqual([path, false]);
        }
    });
});
