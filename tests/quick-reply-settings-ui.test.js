import { describe, expect, jest, test } from '@jest/globals';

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
