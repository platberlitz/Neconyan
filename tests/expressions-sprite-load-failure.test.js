import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';

const source = readFileSync(new URL('../public/scripts/extensions/expressions/index.js', import.meta.url), 'utf8');

function slice(name) {
    const start = source.indexOf(`async function ${name}(`);
    return source.slice(start, source.indexOf('\n}\n', start) + 3);
}

function setup(fetch) {
    const runtime = {
        console: { debug() {}, log() {}, warn() {}, error() {} }, encodeURIComponent, fetch, formatLocaleSlots, uiText,
        managedPersonaAvatar: null, spriteListLoadRevision: 0, spriteCache: {}, failedSpriteFolders: new Set(),
        getManagedPersona: () => null, getChatGeneration: () => 1, getCurrentChatId: () => 'chat',
        getExpressionsList: async () => ['joy'], getExpressionFolderCharacter: () => null,
        getExpressionImageData: sprite => ({ expression: sprite.label, title: sprite.label, type: 'success' }),
        drawSpritesList: jest.fn(async (folder, labels, sprites) => sprites),
        noteFolderSprites: jest.fn(), showSpriteLoadError: jest.fn(),
        $: () => ({ data: () => '' }),
    };
    vm.createContext(runtime);
    vm.runInContext(slice('getSpritesList') + slice('validateImages'), runtime);
    return runtime;
}

describe('a sprite list that cannot be loaded', () => {
    test.each([
        ['the server refuses', async () => ({ ok: false, status: 500 })],
        ['the connection drops', async () => { throw new TypeError('Failed to fetch'); }],
    ])('is an error, never an empty folder, when %s', async (_, fetch) => {
        const runtime = setup(jest.fn(fetch));
        await runtime.validateImages('Nova', true);
        expect(runtime.spriteCache.Nova).toBeUndefined();
        expect(runtime.drawSpritesList).not.toHaveBeenCalled();
        expect(runtime.noteFolderSprites).not.toHaveBeenCalled();
        expect(runtime.showSpriteLoadError).toHaveBeenCalledWith('Nova');
        expect(runtime.failedSpriteFolders.has('Nova')).toBe(true);
    });

    test('loads normally once the server answers again', async () => {
        const fetch = jest.fn(async () => ({ ok: true, json: async () => [{ label: 'joy', path: 'joy.png' }] }));
        fetch.mockImplementationOnce(async () => ({ ok: false, status: 503 }));
        const runtime = setup(fetch);
        await runtime.validateImages('Nova', true);
        await runtime.validateImages('Nova', true);
        expect(runtime.spriteCache.Nova.map(sprite => sprite.label)).toEqual(['joy']);
        expect(runtime.failedSpriteFolders.size).toBe(0);
    });
});
