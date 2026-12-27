import { expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/scripts/preset-manager.js', import.meta.url), 'utf8');
const handler = source.match(/'\[data-preset-manager-rename\]', (async function \(\) \{[\s\S]*?\n {4}\})\);/)[1];

async function rename(typed) {
    const manager = { isAdvancedFormatting: () => false, getSelectedPresetName: () => 'Old', readPresetExtensionField: () => ({}), renamePreset: jest.fn(), writePresetExtensionField: jest.fn() };
    const getSanitizedFilename = jest.fn(async name => {
        if (!name) throw new Error('No file name was given.');
        return name.replace('/', '');
    });
    const debug = jest.fn();
    const run = runInNewContext(`(${handler})`, {
        $: () => ({ data: () => 'novel' }), getPresetManager: () => manager, getSanitizedFilename, Popup: { show: { input: async () => typed } },
        t: strings => strings[0], console: { debug, warn: jest.fn() }, equalsIgnoreCaseAndAccents: (a, b) => a === b,
        eventSource: { emit: jest.fn() }, event_types: {}, toastr: { success: jest.fn(), warning: jest.fn() },
    });
    await run.call({});
    return { manager, getSanitizedFilename, debug };
}

test.each([['cancelled', null], ['left empty', '']])('a preset rename that is %s stops without asking the server', async (_, typed) => {
    const { manager, getSanitizedFilename, debug } = await rename(typed);
    expect(getSanitizedFilename).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith('Preset rename cancelled');
    expect(manager.renamePreset).not.toHaveBeenCalled();
});

test('a typed name is still cleaned by the server before the rename', async () => {
    const { manager, getSanitizedFilename } = await rename('New/name');
    expect(getSanitizedFilename).toHaveBeenCalledWith('New/name');
    expect(manager.renamePreset).toHaveBeenCalledWith('Newname');
});
