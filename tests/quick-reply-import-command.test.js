import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const registeredCommands = new Map();

class MockSlashCommand {
    static fromProps(props) {
        return { ...props };
    }
}

class MockSlashCommandParser {
    static addCommandObject(command) {
        registeredCommands.set(command.name, command);
    }
}

class MockSlashCommandArgument {
    static fromProps(props) {
        return { ...props };
    }
}

class MockSlashCommandNamedArgument {
    static fromProps(props) {
        return { ...props };
    }
}

class MockQuickReplySet {
    static list = [];
    static sets = new Map();

    static get(name) {
        return this.sets.get(name);
    }
}

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommand.js', () => ({
    SlashCommand: MockSlashCommand,
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandParser.js', () => ({
    SlashCommandParser: MockSlashCommandParser,
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandArgument.js', () => ({
    ARGUMENT_TYPE: {
        STRING: 'string',
        NUMBER: 'number',
        BOOLEAN: 'boolean',
        LIST: 'list',
        CLOSURE: 'closure',
        VARIABLE_NAME: 'varname',
    },
    SlashCommandArgument: MockSlashCommandArgument,
    SlashCommandNamedArgument: MockSlashCommandNamedArgument,
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandClosure.js', () => ({
    SlashCommandClosure: class SlashCommandClosure {},
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js', () => ({
    enumIcons: {
        user: 'U',
        assistant: 'A',
        group: 'G',
        qr: 'Q',
    },
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandDebugController.js', () => ({
    SlashCommandDebugController: class SlashCommandDebugController {},
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandScope.js', () => ({
    SlashCommandScope: class SlashCommandScope {},
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandAbortController.js', () => ({
    SlashCommandAbortController: class SlashCommandAbortController {},
}));

await jest.unstable_mockModule('../public/scripts/slash-commands/SlashCommandEnumValue.js', () => ({
    SlashCommandEnumValue: class SlashCommandEnumValue {},
    enumTypes: {
        enum: 'enum',
    },
}));

await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
}));

await jest.unstable_mockModule('../public/scripts/shown-error.js', () => ({
    shownError: (error) => String(error),
}));

await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    isTrueBoolean: (value) => Boolean(value),
}));

await jest.unstable_mockModule('../public/scripts/extensions/quick-reply/api/QuickReplyApi.js', () => ({
    QuickReplyApi: class QuickReplyApi {},
}));

await jest.unstable_mockModule('../public/scripts/extensions/quick-reply/src/QuickReply.js', () => ({
    QuickReply: class QuickReply {},
}));

await jest.unstable_mockModule('../public/scripts/extensions/quick-reply/src/QuickReplySet.js', () => ({
    QuickReplySet: MockQuickReplySet,
}));

const { SlashCommandHandler } = await import('../public/scripts/extensions/quick-reply/src/SlashCommandHandler.js');

function getImportCommand() {
    const mockApi = {
        listGlobalSets: () => [],
        listChatSets: () => [],
        getSetByName: () => undefined,
    };
    const handler = new SlashCommandHandler(mockApi);
    handler.init();
    return registeredCommands.get('import');
}

function captureError(fn) {
    try {
        fn();
        return null;
    } catch (error) {
        return error;
    }
}

beforeEach(() => {
    registeredCommands.clear();
    MockQuickReplySet.list = [];
    MockQuickReplySet.sets.clear();
});

afterEach(() => {
    delete global.qrEnumProviderExecutables;
});

describe('Quick Reply /import command', () => {
    test('reports args.from and does not leak global.name when set and QR are missing', () => {
        const importCommand = getImportCommand();
        const hadOwnName = Object.prototype.hasOwnProperty.call(global, 'name');
        const previousName = global.name;

        global.name = 'leaked-window-name';
        try {
            const error = captureError(() => importCommand.callback({ from: 'MissingSet.MissingQr' }, ['fn']));
            expect(error).toBeInstanceOf(Error);
            expect(error.message).toBe('No Quick Reply found for "MissingSet.MissingQr".');
        } finally {
            if (hadOwnName) {
                global.name = previousName;
            } else {
                delete global.name;
            }
        }
    });

    test('reports args.from when set exists but QR label is missing', () => {
        MockQuickReplySet.sets.set('KnownSet', {
            name: 'KnownSet',
            qrList: [{ label: 'OtherQr', message: '/echo ok' }],
        });
        const importCommand = getImportCommand();

        const error = captureError(() => importCommand.callback({ from: 'KnownSet.MissingQr' }, ['fn']));
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('No Quick Reply found for "KnownSet.MissingQr".');
    });
});
