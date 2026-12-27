import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';

const root = path.dirname(fileURLToPath(import.meta.url));
const script = fs.readFileSync(path.join(root, '..', 'public', 'script.js'), 'utf8');
const extensions = fs.readFileSync(path.join(root, '..', 'public', 'scripts', 'extensions.js'), 'utf8');

describe('start-up extension list prefetch', () => {
    test('starts the extension list request before the translations load', () => {
        const character = script.indexOf('startupCharacterListPromise = fetch(\'/api/characters/all\'');
        const discovery = script.indexOf('prefetchExtensionDiscovery();');
        const locales = script.indexOf('await initLocales(initialSettingsData);', character);
        expect(character).toBeGreaterThan(-1);
        expect(discovery).toBeGreaterThan(character);
        expect(discovery).toBeLessThan(locales);
    });

    test('discoverExtensions consumes one prefetched response and clears the slot', () => {
        const start = extensions.indexOf('async function discoverExtensions()');
        const source = extensions.slice(start, extensions.indexOf('\n}\n', start));
        expect(extensions).toContain('startupDiscoveryPromise ??= fetch(\'/api/extensions/discover?manifests=1\');');
        expect(source).toContain('const pendingResponse = startupDiscoveryPromise;');
        expect(source).toContain('startupDiscoveryPromise = null;');
        expect(source).toContain('await (pendingResponse ?? fetch(\'/api/extensions/discover?manifests=1\'));');
    });
});
