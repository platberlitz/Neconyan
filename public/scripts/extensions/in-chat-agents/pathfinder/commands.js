import { SlashCommand } from '../../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from '../../../slash-commands/SlashCommandArgument.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';

import { isPathfinderSubmoduleEnabled } from '../agent-store.js';
import { findNodeById } from './tree-store.js';
import { getTreeViewWithAutoBuild } from './tree-builder.js';
import { getActivePathfinderCardScope } from './runtime-scope.js';
import { createEntry } from './entry-manager.js';
import { getReadableBooks, getWritableBooks, getToolWriteOptions, isToolReadCurrent } from './pathfinder-tool-bridge.js';

const registeredCommands = [];

function findNodesByName(tree, lowerQuery, matches = []) {
    if (!tree) return matches;
    if (String(tree.name || '').toLowerCase().includes(lowerQuery)) {
        matches.push(tree);
    }
    for (const child of tree.children || []) {
        findNodesByName(child, lowerQuery, matches);
    }
    return matches;
}

function buildCommand(props) {
    return SlashCommand.fromProps({
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: props.argumentDescription,
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: true,
            }),
        ],
        ...props,
    });
}

export function removeCommands() {
    for (const command of registeredCommands.splice(0)) {
        for (const name of [command.name, ...(command.aliases || [])]) {
            if (SlashCommandParser.commands?.[name] === command) {
                delete SlashCommandParser.commands[name];
            }
        }
    }
}

export function initCommands(registerSlashCommand) {
    removeCommands();

    const registerCommand = (command) => {
        if (typeof SlashCommandParser?.addCommandObject === 'function') {
            SlashCommandParser.addCommandObject(command);
            registeredCommands.push(command);
            return;
        }

        if (typeof registerSlashCommand === 'function') {
            registerSlashCommand(command.name, command.callback, command.aliases, command.helpString);
            registeredCommands.push(command);
        }
    };

    registerCommand(buildCommand({
        name: 'pf-remember',
        helpString: 'Force Pawthfinder to save something to memory.',
        argumentDescription: 'Content to remember',
        callback: async (_, content) => {
            if (!isPathfinderSubmoduleEnabled()) {
                return 'Pawthfinder is disabled.';
            }
            content = String(content || '').trim();
            if (!content) return 'Nothing to remember.';
            const books = getWritableBooks();
            if (books.length === 0) return 'No writable Pawthfinder-enabled lorebooks.';
            const bookName = books[0];
            const origin = globalThis.window?.SillyTavern?.getContext?.();
            const chatId = origin?.getCurrentChatId?.() ?? origin?.chatId;
            const isCurrent = () => {
                const current = globalThis.window?.SillyTavern?.getContext?.();
                return (current?.getCurrentChatId?.() ?? current?.chatId) === chatId && current?.chatMetadata === origin?.chatMetadata;
            };
            try {
                const result = await createEntry(bookName, content.slice(0, 50), content, [], getToolWriteOptions(bookName, { isCurrent }));
                return `Remembered in "${result.bookName}".`;
            } catch (err) {
                return `Error: ${err.message}`;
            }
        },
    }));

    registerCommand(buildCommand({
        name: 'pf-search',
        helpString: 'Force Pawthfinder to search the waypoint map.',
        argumentDescription: 'Search query',
        callback: async (_, query) => {
            if (!isPathfinderSubmoduleEnabled()) {
                return 'Pawthfinder is disabled.';
            }
            query = String(query || '').trim();
            if (!query) return 'No search query.';
            const q = query.toLowerCase();
            const results = [];
            const scope = getActivePathfinderCardScope();
            for (const bookName of getReadableBooks()) {
                const tree = await getTreeViewWithAutoBuild(bookName, scope);
                if (!tree || !isToolReadCurrent(bookName)) continue;
                const exact = findNodeById(tree, query);
                const matches = exact ? [exact] : findNodesByName(tree, q);
                for (const node of matches) {
                    results.push({ bookName, text: `${bookName}: ${node.name} (${(node.entries || []).length} entries)${node.id ? ` [id: ${node.id}]` : ''}` });
                }
            }
            return results.filter(result => isToolReadCurrent(result.bookName)).map(result => result.text).join('\n') || 'No waypoints found matching query.';
        },
    }));
}
