import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { expect, test } from '@jest/globals';

const read = file => readFileSync(new URL(`../public/scripts/extensions/regex/${file}`, import.meta.url), 'utf8');

function slice(source, name) {
    const start = source.indexOf(`function ${name}(`);
    expect(start).toBeGreaterThan(-1);
    return source.slice(start, source.indexOf('\n}', start) + 2);
}

function deleteWhileOpen(allowed, deleted, open) {
    const context = vm.createContext({
        extension_settings: { character_allowed_regex: [...allowed] },
        accountStorage: { getItem: () => null, removeItem: () => {} },
        saveSettingsDebounced: () => {},
        characters: [{ avatar: 'Alice.png' }, { avatar: 'Bram.png' }],
        this_chid: open,
        deleted,
    });
    vm.runInContext(`${slice(read('engine.js'), 'disallowScopedScripts')}\n${slice(read('index.js'), 'purgeEmbeddedRegexScripts')}\npurgeEmbeddedRegexScripts({ character: { avatar: deleted } });`, context);
    return [...context.extension_settings.character_allowed_regex];
}

test('deleting a character withdraws its own script permission', () => {
    expect(deleteWhileOpen(['Alice.png', 'Bram.png'], 'Alice.png', undefined)).toEqual(['Bram.png']);
});

test('deleting a character leaves the permission of the open one alone', () => {
    expect(deleteWhileOpen(['Alice.png', 'Bram.png'], 'Alice.png', 1)).toEqual(['Bram.png']);
});
