'use strict';

/* global globalThis */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';

import * as api from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js';
import { CARD_KEY, CHAT_KEY, SETTINGS_KEY } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';
import { ENTRY_KEYS, hasChat, hostBusy, registerStoryCommand, shouldPresent } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/shell.js';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const source = relative => readFileSync(fileURLToPath(new URL(relative, extensionRoot)), 'utf8');
const staticImports = text => [...text.matchAll(/^import\s+(?:[^'"]*?from\s+)?['"]([^'"]+)['"];?/gmu)].map(match => match[1]);

let context;

function makeContext(patch = {}) {
    return {
        chatId: 'chat-lazy-entry',
        characterId: '0',
        chat: [{ mes: 'The kettle had only just cooled.', is_user: false, extra: {} }],
        chatMetadata: {},
        characters: {
            0: { avatar: 'miso.png', data: { extensions: { [CARD_KEY]: { default: true, instruction: '' } } } },
            1: { avatar: 'nori.png', data: { extensions: { [CARD_KEY]: { default: false, instruction: '' } } } },
            2: { avatar: 'taro.png', data: { extensions: { [CARD_KEY]: { default: 'yes', instruction: '' } } } },
            3: { avatar: 'plain.png', data: { extensions: {} } },
        },
        extensionSettings: { [SETTINGS_KEY]: {} },
        ...patch,
    };
}

function useContext(next) {
    context = next;
    globalThis.SillyTavern = { getContext: () => context };
}

function makeSlashCommands() {
    const added = [];
    class SlashCommand {
        constructor(props) { Object.assign(this, props); }
        static fromProps(props) { return new SlashCommand(props); }
    }
    class SlashCommandArgument {
        constructor(props) { Object.assign(this, props); }
        static fromProps(props) { return new SlashCommandArgument(props); }
    }
    return {
        added,
        SlashCommand,
        SlashCommandArgument,
        ARGUMENT_TYPE: { STRING: 'string' },
        SlashCommandParser: { addCommandObject: command => added.push(command) },
    };
}

beforeEach(() => {
    useContext(makeContext());
});

afterEach(() => {
    delete globalThis.SillyTavern;
    delete globalThis.document;
});

describe('Story Mode lazy entry keys', () => {
    it('reads the chat, card and settings keys that core.js documents', () => {
        expect(ENTRY_KEYS).toEqual({ SETTINGS_KEY, CHAT_KEY, CARD_KEY });
        expect(Object.isFrozen(ENTRY_KEYS)).toBe(true);
    });

    it('answers the open-chat question exactly like api.hasChat()', () => {
        for (const patch of [
            {},
            { chatId: undefined },
            { chatId: '', chat: [] },
            { chatId: '', chat: [{ mes: 'One line.' }] },
            { chat: undefined },
        ]) {
            useContext(makeContext(patch));
            expect(hasChat(context)).toBe(api.hasChat());
        }
        expect(hasChat(makeContext({ chatId: '', chat: [] }))).toBe(false);
        expect(hasChat(makeContext({ chatId: '', chat: [{ mes: 'One line.' }] }))).toBe(true);
    });
});

describe('Story Mode lazy entry reads the chat like the writing tools', () => {
    const cases = [
        ['no chat open', { chatId: undefined, chat: [] }, false],
        ['nothing decided', { chatMetadata: {} }, true],
        ['a card that defaults off', { characterId: '1' }, false],
        ['a card with a non-boolean default', { characterId: '2' }, false],
        ['a card without a Story Mode field', { characterId: '3' }, false],
        ['no selected character', { characterId: undefined, characters: {} }, false],
        ['the chat flag on', { chatMetadata: { [CHAT_KEY]: { enabled: true } } }, true],
        ['the chat flag off', { chatMetadata: { [CHAT_KEY]: { enabled: false } } }, false],
        ['the chat flag on for a card that defaults off', { characterId: '1', chatMetadata: { [CHAT_KEY]: { enabled: true } } }, true],
        ['the chat flag off for a card that defaults on', { chatMetadata: { [CHAT_KEY]: { enabled: false } } }, false],
        ['a non-boolean chat flag', { characterId: '1', chatMetadata: { [CHAT_KEY]: { enabled: 'yes' } } }, false],
        ['the global default on', { characterId: '3', extensionSettings: { [SETTINGS_KEY]: { defaultOn: true } } }, true],
        ['the global default on behind a card that defaults off', { characterId: '1', extensionSettings: { [SETTINGS_KEY]: { defaultOn: true } } }, false],
        ['the global default off', { characterId: '3', extensionSettings: { [SETTINGS_KEY]: { defaultOn: false } } }, false],
        ['a group chat, which has no card', { groupId: 'group-1', characters: {} }, false],
        ['a group chat with the global default on', { groupId: 'group-1', characters: {}, extensionSettings: { [SETTINGS_KEY]: { defaultOn: true } } }, true],
        ['a group chat with the chat flag on', { groupId: 'group-1', chatMetadata: { [CHAT_KEY]: { enabled: true } } }, true],
    ];

    it.each(cases)('%s', (_name, patch, expected) => {
        useContext(makeContext(patch));
        expect(api.isEnabled()).toBe(expected);
        expect(shouldPresent(context)).toBe(expected);
    });

    it('takes the extension settings only from the open host context', () => {
        useContext(makeContext({ characterId: '3' }));
        expect(shouldPresent(context)).toBe(false);
        context.extensionSettings[SETTINGS_KEY].defaultOn = true;
        expect(shouldPresent(context)).toBe(true);
    });
});

describe('Story Mode lazy entry busy state', () => {
    it('reports only what the host shows while the writing tools have not run', () => {
        expect(hostBusy(context)).toBe(false);
        expect(hostBusy(context)).toBe(api.isBusy());

        globalThis.document = { body: { dataset: { generating: 'true' } }, getElementById: () => null };
        expect(hostBusy(context)).toBe(true);
        expect(api.isBusy()).toBe(true);

        globalThis.document = { body: { dataset: {} }, getElementById: id => (id === 'send_form' ? { classList: { contains: name => name === 'sb-generating-controls' } } : null) };
        expect(hostBusy(context)).toBe(true);
        expect(api.isBusy()).toBe(true);

        globalThis.document = { body: { dataset: {} }, getElementById: () => null };
        expect(hostBusy(context)).toBe(false);

        useContext(makeContext({ swipe: { state: () => 'swiping' } }));
        expect(hostBusy(context)).toBe(true);
        expect(api.isBusy()).toBe(true);
    });
});

describe('Story Mode /story command', () => {
    // The command is registered once per page, so this is one sequence from the entry to the loaded tools.
    it('registers once and hands the command to the newest handler', () => {
        useContext(makeContext());
        expect(registerStoryCommand({ onToggle: () => 'ignored' })).toBe(false);

        const entry = jest.fn(() => 'entry');
        const first = jest.fn(() => 'first');
        const tools = jest.fn(() => 'tools');
        const slash = makeSlashCommands();
        useContext({ ...makeContext(), ...slash });

        expect(registerStoryCommand({ onToggle: entry })).toBe(true);
        expect(slash.added).toHaveLength(1);
        expect(slash.added[0]).toMatchObject({
            name: 'meownuscript',
            aliases: ['story'],
            returns: 'on or off',
            helpString: 'Makes the current chat a Meownuscript story or stops treating it as one. With no argument it switches.',
        });
        expect(slash.added[0].unnamedArgumentList).toHaveLength(1);
        expect(slash.added[0].unnamedArgumentList[0]).toMatchObject({
            description: 'on, off or toggle',
            typeList: ['string'],
            isRequired: false,
            enumList: ['on', 'off', 'toggle'],
        });

        expect(slash.added[0].callback({}, 'off')).toBe('entry');
        expect(entry).toHaveBeenCalledTimes(1);
        expect(entry).toHaveBeenCalledWith('off');

        expect(registerStoryCommand({ onToggle: first })).toBe(true);
        expect(slash.added).toHaveLength(1);
        expect(slash.added[0].callback({}, undefined)).toBe('first');
        expect(first).toHaveBeenCalledTimes(1);
        expect(first).toHaveBeenCalledWith('');
        expect(entry).toHaveBeenCalledTimes(1);

        // The loaded tools take the command over through api.registerCommands.
        expect(api.registerCommands({ onToggle: tools })).toBe(true);
        expect(slash.added).toHaveLength(1);
        expect(slash.added[0].callback({}, 'on')).toBe('tools');
        expect(tools).toHaveBeenCalledTimes(1);
        expect(tools).toHaveBeenCalledWith('on');
        expect(first).toHaveBeenCalledTimes(1);
    });
});

describe('Story Mode entry stays light', () => {
    it('index.js imports only the shell and loads the writing tools on demand', () => {
        const entry = source('index.js');
        expect(staticImports(entry)).toEqual(['./src/shell.js']);
        expect(entry).toContain('import(\'./src/main.js\')');
        expect(entry).not.toContain('./src/api.js');
        expect(entry).not.toContain('./src/ui.js');
        expect(entry).not.toContain('./src/core.js');
        // Whatever the writing tools show when they start, such as the first-use hint, is in the page
        // once this resolves, so a test can wait for it before it looks.
        expect(entry).toContain('settled: () => mainLoading ?? Promise.resolve()');
    });

    it('the shell imports nothing', () => {
        const shell = source('src/shell.js');
        expect(staticImports(shell)).toEqual([]);
        expect(shell).not.toMatch(/^\s*import\s/mu);
    });

    it('the writing tools keep the startup chrome through the shell', () => {
        expect(source('src/ui.js')).toContain('from \'./shell.js\'');
        expect(source('src/api.js')).toContain('from \'./shell.js\'');
        expect(source('src/main.js')).toContain('import { assertCapabilities, observeHostBusy, openStoryMode } from \'./shell.js\'');
    });
});
