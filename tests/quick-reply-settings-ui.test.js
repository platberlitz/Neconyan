import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../public/script.js', () => ({
    getRequestHeaders: jest.fn(() => ({})),
    substituteParams: value => value,
}));

await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    getCurrentLocale: () => 'en',
    localizeMessage: text => text,
    t: (strings, ...values) => strings.reduce((text, part, index) => text + values[index - 1] + part),
    translate: text => text,
}));

await jest.unstable_mockModule('../public/scripts/popup.js', () => ({
    Popup: { show: { confirm: jest.fn(), input: jest.fn() } },
    POPUP_RESULT: { AFFIRMATIVE: 1 },
    POPUP_TYPE: { CONFIRM: 1 },
}));

await jest.unstable_mockModule('../public/scripts/slash-commands.js', () => ({
    executeSlashCommandsOnChatInput: jest.fn(),
    executeSlashCommandsWithOptions: jest.fn(),
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandScope.js', () => ({
    SlashCommandScope: class SlashCommandScope {},
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandParser.js', () => ({
    SlashCommandParser: class SlashCommandParser {
        parse() {
            return {
                execute: jest.fn(async () => ({ pipe: undefined })),
                scope: { setMacro: jest.fn() },
            };
        }
    },
}));

await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    debounceAsync: fn => fn,
    escapeHtml: str => String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;'),
    getSortableDelay: jest.fn(() => 0),
}));

await jest.unstable_mockModule('../public/scripts/extensions/quick-reply/src/QuickReply.js', () => ({
    QuickReply: class QuickReply {},
}));

await jest.unstable_mockModule('../public/scripts/extensions/quick-reply/src/QuickReplySettings.js', () => ({
    QuickReplySettings: class QuickReplySettings {},
}));

const { Popup } = await import('../public/scripts/popup.js');
const { SettingsUi } = await import('../public/scripts/extensions/quick-reply/src/ui/SettingsUi.js');
const { QuickReplySet } = await import('../public/scripts/extensions/quick-reply/src/QuickReplySet.js');

function createLink(name) {
    return { set: { name } };
}

describe('Quick Reply settings deletion', () => {
    test('purges matching links by normalized set name across every active scope', async () => {
        const settings = {
            config: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink(' memory sharding '),
                    createLink('Global Other'),
                ],
            },
            chatConfig: {
                setList: [
                    createLink('MEMORY SHARDING'),
                    createLink('Chat Other'),
                ],
            },
            charConfig: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink('Character Other'),
                ],
            },
            save: jest.fn(),
        };
        const deletedSet = {
            name: 'Memory Sharding',
            delete: jest.fn(async () => true),
        };

        const ui = new SettingsUi(settings);
        await ui.doDeleteQrSet(deletedSet);

        expect(deletedSet.delete).toHaveBeenCalledTimes(1);
        expect(settings.config.setList).toEqual([createLink('Global Other')]);
        expect(settings.chatConfig.setList).toEqual([createLink('Chat Other')]);
        expect(settings.charConfig.setList).toEqual([createLink('Character Other')]);
        expect(settings.save).toHaveBeenCalledTimes(1);
    });

    test('keeps active links when set deletion fails', async () => {
        const settings = {
            config: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink('Global Other'),
                ],
            },
            chatConfig: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink('Chat Other'),
                ],
            },
            charConfig: {
                setList: [
                    createLink('Memory Sharding'),
                    createLink('Character Other'),
                ],
            },
            save: jest.fn(),
        };
        const deletedSet = {
            name: 'Memory Sharding',
            delete: jest.fn(async () => false),
        };

        const ui = new SettingsUi(settings);
        await expect(ui.doDeleteQrSet(deletedSet)).resolves.toBe(false);

        expect(deletedSet.delete).toHaveBeenCalledTimes(1);
        expect(settings.config.setList).toEqual([createLink('Memory Sharding'), createLink('Global Other')]);
        expect(settings.chatConfig.setList).toEqual([createLink('Memory Sharding'), createLink('Chat Other')]);
        expect(settings.charConfig.setList).toEqual([createLink('Memory Sharding'), createLink('Character Other')]);
        expect(settings.save).not.toHaveBeenCalled();
    });
});

describe('Quick Reply set names in questions', () => {
    const name = '<img src="x"> & \'Co\'';
    const escapedName = '&lt;img src=&quot;x&quot;&gt; &amp; &#39;Co&#39;';

    test('escapes the name before asking to delete or replace a set', async () => {
        const qrs = { name };
        QuickReplySet.list.push(qrs);
        Popup.show.confirm.mockReset().mockResolvedValue(false);
        Popup.show.input.mockReset().mockResolvedValue(name);
        try {
            const ui = new SettingsUi({});
            ui.currentQrSet = qrs;
            await ui.deleteQrSet();
            await ui.addQrSet();

            const questions = Popup.show.confirm.mock.calls.map(call => call[1]);
            expect(questions).toHaveLength(2);
            for (const question of questions) {
                expect(question).toContain(`"${escapedName}"`);
                expect(question).not.toContain('<img');
            }
            expect(qrs.name).toBe(name);
        } finally {
            QuickReplySet.list.splice(QuickReplySet.list.indexOf(qrs), 1);
        }
    });
});

describe('Quick Reply builder set guards', () => {
    function createGuardedSet(name, options) {
        return { name, disableSend: false, injectInput: false, addQuickReply: jest.fn(), save: jest.fn(), ...options };
    }

    test.each([
        ['disableSend', 'only puts text in the message box'],
        ['injectInput', 'adds what you typed to every button'],
    ])('refuses command-style buttons in a set with %s on', async (option, warning) => {
        const qrs = createGuardedSet(`Guarded ${option}`, { [option]: true });
        QuickReplySet.list.push(qrs);
        global.toastr = { warning: jest.fn(), success: jest.fn() };
        try {
            const ui = new SettingsUi({});
            for (const mode of ['box', 'direct', 'ask', 'command']) {
                await expect(ui.addBuiltQuickReply({ label: 'Go', mode, text: 'x', setName: qrs.name })).resolves.toBe(false);
            }
            expect(qrs.addQuickReply).not.toHaveBeenCalled();
            expect(global.toastr.warning).toHaveBeenCalledTimes(4);
            expect(global.toastr.warning.mock.calls[0][0]).toContain(warning);
        } finally {
            QuickReplySet.list.splice(QuickReplySet.list.indexOf(qrs), 1);
            delete global.toastr;
        }
    });
});

describe('Quick Reply set rename', () => {
    function createOptionsCollection(items) {
        return {
            length: items.length,
            [Symbol.iterator]: () => items[Symbol.iterator](),
        };
    }

    beforeEach(() => {
        Popup.show.input.mockReset();
    });

    test('updates dropdown option when old name contains quotes, backslashes, or selector characters', async () => {
        const oldName = 'Quote "and" \\ [bracket]';
        const newName = 'Renamed "set" \\ [ok]';
        const currentQrSet = { name: oldName, save: jest.fn(async () => {}) };
        QuickReplySet.list.push(currentQrSet);
        Popup.show.input.mockResolvedValue(newName);

        const settings = {
            config: { setList: [createLink(oldName), createLink('Global Other')] },
            chatConfig: { setList: [createLink(oldName), createLink('Chat Other')] },
            charConfig: { setList: [createLink(oldName), createLink('Character Other')] },
            save: jest.fn(),
        };

        const optionItems = [
            { value: oldName, textContent: oldName },
            { value: 'Other Set', textContent: 'Other Set' },
        ];
        const currentSet = {
            options: createOptionsCollection(optionItems),
            value: oldName,
            querySelector: jest.fn(() => {
                throw new SyntaxError('Unescaped selector should not be called');
            }),
        };

        const ui = new SettingsUi(settings);
        ui.currentQrSet = currentQrSet;
        ui.currentSet = currentSet;
        ui.onQrSetChange = jest.fn();
        ui.prepareGlobalSetList = jest.fn();
        ui.prepareChatSetList = jest.fn();
        ui.prepareCharacterSetList = jest.fn();

        const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
        try {
            await expect(ui.renameQrSet()).resolves.toBeUndefined();

            expect(currentSet.querySelector).not.toHaveBeenCalled();
            expect(optionItems[0]).toEqual({ value: newName, textContent: newName });
            expect(optionItems[1]).toEqual({ value: 'Other Set', textContent: 'Other Set' });
            expect(currentSet.value).toBe(newName);
            expect(currentQrSet.name).toBe(newName);
            expect(currentQrSet.save).toHaveBeenCalledTimes(1);
            expect(settings.save).toHaveBeenCalledTimes(1);
            expect(settings.config.setList).toEqual([createLink(newName), createLink('Global Other')]);
            expect(settings.chatConfig.setList).toEqual([createLink(newName), createLink('Chat Other')]);
            expect(settings.charConfig.setList).toEqual([createLink(newName), createLink('Character Other')]);
            expect(ui.onQrSetChange).toHaveBeenCalledTimes(1);
            expect(ui.prepareGlobalSetList).toHaveBeenCalledTimes(1);
            expect(ui.prepareChatSetList).toHaveBeenCalledTimes(1);
            expect(ui.prepareCharacterSetList).toHaveBeenCalledTimes(1);
        } finally {
            infoSpy.mockRestore();
            QuickReplySet.list.splice(QuickReplySet.list.indexOf(currentQrSet), 1);
        }
    });

    test('completes rename and list refreshes when matching option is absent', async () => {
        const oldName = 'Quote "and" \\ [bracket]';
        const newName = 'Renamed "set" \\ [ok]';
        const currentQrSet = { name: oldName, save: jest.fn(async () => {}) };
        QuickReplySet.list.push(currentQrSet);
        Popup.show.input.mockResolvedValue(newName);

        const settings = {
            config: { setList: [createLink(oldName)] },
            chatConfig: { setList: [] },
            charConfig: { setList: [] },
            save: jest.fn(),
        };

        const optionItems = [{ value: 'Other Set', textContent: 'Other Set' }];
        const currentSet = {
            options: createOptionsCollection(optionItems),
            value: oldName,
            querySelector: jest.fn(() => {
                throw new SyntaxError('Unescaped selector should not be called');
            }),
        };

        const ui = new SettingsUi(settings);
        ui.currentQrSet = currentQrSet;
        ui.currentSet = currentSet;
        ui.onQrSetChange = jest.fn();
        ui.prepareGlobalSetList = jest.fn();
        ui.prepareChatSetList = jest.fn();
        ui.prepareCharacterSetList = jest.fn();

        const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
        try {
            await expect(ui.renameQrSet()).resolves.toBeUndefined();

            expect(currentSet.querySelector).not.toHaveBeenCalled();
            expect(optionItems[0]).toEqual({ value: 'Other Set', textContent: 'Other Set' });
            expect(currentSet.value).toBe(newName);
            expect(ui.onQrSetChange).toHaveBeenCalledTimes(1);
            expect(ui.prepareGlobalSetList).toHaveBeenCalledTimes(1);
            expect(ui.prepareChatSetList).toHaveBeenCalledTimes(1);
            expect(ui.prepareCharacterSetList).toHaveBeenCalledTimes(1);
        } finally {
            infoSpy.mockRestore();
            QuickReplySet.list.splice(QuickReplySet.list.indexOf(currentQrSet), 1);
        }
    });
});

describe('Quick Reply set colour', () => {
    // Like the real picker, reports every colour it is given, including ones set by the app.
    function createPicker() {
        const listeners = [];
        const report = rgba => {
            const detail = { rgba, rgb: rgba.replace(/^rgba\((.*), 1\)$/, 'rgb($1)') };
            listeners.forEach(listener => listener({ detail }));
        };
        return {
            addEventListener: (_type, listener) => listeners.push(listener),
            set color(value) {
                report(value === 'transparent' ? 'rgba(0, 0, 0, 0)' : value.replace(/^rgb\((.*)\)$/, 'rgba($1, 1)'));
            },
            pick: report,
        };
    }

    function openEditor(color) {
        const qrs = Object.assign(new QuickReplySet(), {
            name: 'Coloured set', color, save: jest.fn(), updateColor: jest.fn(), renderSettings: jest.fn(),
        });
        QuickReplySet.list.push(qrs);
        const picker = createPicker();
        const elements = { '#qr--color': picker };
        const ui = new SettingsUi({});
        ui.dom = {
            closest: () => ({}),
            querySelector: selector => elements[selector] ??= { addEventListener: jest.fn(), append: jest.fn() },
        };
        elements['#qr--set'] = { value: qrs.name, addEventListener: jest.fn(), append: jest.fn() };
        global.$ = () => ({ sortable: jest.fn() });
        global.document = { createElement: () => ({ setAttribute: jest.fn() }) };
        ui.prepareQrEditor();
        // The picker reports its colour once more when it is attached to the page.
        picker.color = color;
        return { ui, qrs, picker };
    }

    afterEach(() => {
        QuickReplySet.list.length = 0;
        delete global.$;
        delete global.document;
    });

    test.each(['rgba(108, 32, 32, 1)', 'rgb(108, 32, 32)', 'rgba(0, 0, 0, 0)'])('showing a set saved as %s does not save it again', color => {
        const { ui, qrs } = openEditor(color);
        ui.onQrSetChange();
        expect(qrs.save).not.toHaveBeenCalled();
        expect(qrs.color).toBe(color);
    });

    test('a newly picked colour is saved once', () => {
        const { qrs, picker } = openEditor('rgba(108, 32, 32, 1)');
        picker.pick('rgba(20, 120, 200, 1)');
        expect(qrs.color).toBe('rgb(20, 120, 200)');
        expect(qrs.save).toHaveBeenCalledTimes(1);
        expect(qrs.updateColor).toHaveBeenCalledTimes(1);
    });
});
