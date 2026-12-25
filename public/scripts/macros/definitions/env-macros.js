import { MacroRegistry, MacroCategory, MacroValueType } from '../engine/MacroRegistry.js';
import { getCastMacroValue } from '../../character-cast.js';
import { uiText } from '../../ui-text.js';

/** @typedef {import('../engine/MacroEnv.types.js').MacroEnv} MacroEnv */

/**
 * Registers macros that mostly act as simple accessors to MacroEnv fields
 * (names, character card fields, system metadata, extras) or basic
 * environment flags.
 */
export function registerEnvMacros() {
    // Names and participant macros (from MacroEnv.names)
    MacroRegistry.registerMacro('user', {
        category: MacroCategory.NAMES,
        description: 'Your current Persona username.',
        returns: 'Persona username.',
        handler: ({ env }) => env.names.user,
    });

    MacroRegistry.registerMacro('char', {
        category: MacroCategory.NAMES,
        description: 'The character\'s name.',
        returns: 'Character name.',
        handler: ({ env }) => env.names.char,
    });

    MacroRegistry.registerMacro('char1', {
        category: MacroCategory.NAMES,
        description: 'The first cast member\'s name on a multi-character card, or the character\'s name when the card has no cast.',
        returns: 'First cast member\'s name.',
        exampleUsage: ['{{char1}}'],
        handler: ({ env, name }) => getCastMacroValue(name, env.names.cast, env.names.char),
    });

    MacroRegistry.registerMacro('char2', {
        aliases: [3, 4, 5, 6, 7, 8].map(slot => ({ alias: `char${slot}`, visible: false })),
        category: MacroCategory.NAMES,
        description: 'The second cast member\'s name on a multi-character card (empty when there is none). char3 to char8 return the later members.',
        returns: 'Cast member\'s name.',
        handler: ({ env, name }) => getCastMacroValue(name, env.names.cast, env.names.char),
    });

    MacroRegistry.registerMacro('cast', {
        category: MacroCategory.NAMES,
        description: 'Every cast member\'s name on a multi-character card, joined as \'A, B and C\', or the character\'s name when the card has no cast.',
        returns: 'List of cast member names.',
        exampleUsage: ['{{cast}}'],
        handler: ({ env }) => getCastMacroValue('cast', env.names.cast, env.names.char),
    });

    MacroRegistry.registerMacro('castCount', {
        category: MacroCategory.NAMES,
        description: 'How many cast members the character card lists (0 when it has no cast).',
        returns: 'Number of cast members.',
        handler: ({ env }) => getCastMacroValue('castCount', env.names.cast, env.names.char),
    });

    MacroRegistry.registerMacro('group', {
        aliases: [{ alias: 'charIfNotGroup', visible: false }],
        category: MacroCategory.NAMES,
        description: 'Comma-separated list of group member names (including muted) or the character name in solo chats.',
        returns: 'List of group member names.',
        handler: ({ env }) => env.names.group ?? '',
    });

    MacroRegistry.registerMacro('groupNotMuted', {
        category: MacroCategory.NAMES,
        description: 'Comma-separated list of group member names excluding muted members.',
        returns: 'List of group member names excluding muted members.',
        handler: ({ env }) => env.names.groupNotMuted ?? '',
    });

    MacroRegistry.registerMacro('notChar', {
        category: MacroCategory.NAMES,
        description: 'Comma-separated list of all participants except the current speaker.',
        returns: 'List of all participants except the current speaker.',
        handler: ({ env }) => env.names.notChar ?? '',
    });

    // Group scene macros (from MacroEnv.extra.groupScene, filled only in an open group chat)
    MacroRegistry.registerMacro('groupPresent', {
        category: MacroCategory.NAMES,
        description: 'Comma-separated list of group members in the scene now (not marked away, muted members included).',
        returns: 'List of group members in the scene.',
        handler: ({ env }) => env.extra?.groupScene?.present ?? '',
    });

    MacroRegistry.registerMacro('groupAway', {
        category: MacroCategory.NAMES,
        description: 'Comma-separated list of group members marked away from the scene.',
        returns: 'List of group members who are away.',
        handler: ({ env }) => env.extra?.groupScene?.away ?? '',
    });

    MacroRegistry.registerMacro('sceneLocation', {
        category: MacroCategory.NAMES,
        description: 'The group scene location, if one is set.',
        returns: 'Scene location.',
        handler: ({ env }) => env.extra?.groupScene?.location ?? '',
    });

    MacroRegistry.registerMacro('groupHeard', {
        category: MacroCategory.NAMES,
        unnamedArgs: [
            {
                name: 'messageId',
                type: MacroValueType.INTEGER,
                description: 'Message number to check.',
            },
        ],
        description: 'Comma-separated list of group members who heard a message. Empty when the current speaker did not hear it.',
        returns: 'List of group members who heard the message.',
        exampleUsage: ['{{groupHeard::12}}'],
        handler: ({ env, unnamedArgs: [messageId] }) => {
            const id = Number(messageId);
            if (!Number.isSafeInteger(id) || id < 0) return '';
            return env.extra?.groupScene?.heard?.(id) ?? '';
        },
    });

    // Character card field macros (from MacroEnv.character)
    MacroRegistry.registerMacro('charPrompt', {
        category: MacroCategory.CHARACTER,
        description: 'The character\'s Main Prompt override.',
        returns: 'Character Main Prompt override.',
        handler: ({ env }) => env.character.charPrompt ?? '',
    });

    MacroRegistry.registerMacro('charInstruction', {
        category: MacroCategory.CHARACTER,
        description: 'The character\'s Post-History Instructions override.',
        returns: 'Character Post-History Instructions override.',
        handler: ({ env }) => env.character.charInstruction ?? '',
    });

    MacroRegistry.registerMacro('charDescription', {
        aliases: [{ alias: 'description' }],
        category: MacroCategory.CHARACTER,
        description: 'The character\'s description.',
        returns: 'Character description.',
        handler: ({ env }) => env.character.description ?? '',
    });

    MacroRegistry.registerMacro('charPersonality', {
        aliases: [{ alias: 'personality' }],
        category: MacroCategory.CHARACTER,
        description: 'The character\'s personality.',
        returns: 'Character personality.',
        handler: ({ env }) => env.character.personality ?? '',
    });

    MacroRegistry.registerMacro('charScenario', {
        aliases: [{ alias: 'scenario' }],
        category: MacroCategory.CHARACTER,
        description: 'The character\'s scenario.',
        returns: 'Character scenario.',
        handler: ({ env }) => env.character.scenario ?? '',
    });

    MacroRegistry.registerMacro('persona', {
        category: MacroCategory.CHARACTER,
        description: 'Your current Persona description.',
        returns: 'Persona description.',
        handler: ({ env }) => env.character.persona ?? '',
    });

    MacroRegistry.registerMacro('mesExamplesRaw', {
        category: MacroCategory.CHARACTER,
        description: 'Unformatted dialogue examples from the character card.',
        returns: 'Unformatted dialogue examples.',
        handler: ({ env }) => env.character.mesExamplesRaw ?? '',
    });

    MacroRegistry.registerMacro('mesExamples', {
        category: MacroCategory.CHARACTER,
        description: 'The character\'s dialogue examples, formatted for instruct mode when enabled.',
        returns: 'Formatted dialogue examples.',
        handler: ({ env }) => {
            const raw = env.character.mesExamplesRaw ?? '';
            if (!raw) return '';

            const parseMesExamples = env.extra?.parseMesExamples;

            const isInstruct = !!env.extra?.powerUser?.instruct?.enabled && env.extra?.mainApi !== 'openai';
            const parsed = parseMesExamples(raw, isInstruct);

            if (!Array.isArray(parsed) || parsed.length === 0) {
                return '';
            }
            if (!isInstruct) {
                return parsed.join('');
            }

            const formatInstructModeExamples = env.extra?.formatInstructModeExamples;
            const formatted = formatInstructModeExamples(parsed, env.names.user, env.names.char);
            return Array.isArray(formatted) ? formatted.join('') : '';
        },
    });

    MacroRegistry.registerMacro('charDepthPrompt', {
        category: MacroCategory.CHARACTER,
        description: 'The character\'s @ Depth Note.',
        returns: 'Character @ Depth Note.',
        handler: ({ env }) => env.character.charDepthPrompt ?? '',
    });

    MacroRegistry.registerMacro('charCreatorNotes', {
        aliases: [{ alias: 'creatorNotes' }],
        category: MacroCategory.CHARACTER,
        description: 'Creator notes from the character card.',
        returns: 'Creator notes.',
        handler: ({ env }) => env.character.creatorNotes ?? '',
    });

    MacroRegistry.registerMacro('charFirstMessage', {
        aliases: [{ alias: 'greeting' }],
        category: MacroCategory.CHARACTER,
        unnamedArgs: [
            {
                name: 'index',
                optional: true,
                defaultValue: '0',
                type: MacroValueType.INTEGER,
                description: '0-based index. 0 (default) returns the main greeting, 1 and up return alternate greetings.',
            },
        ],
        description: 'The character\'s first message / greeting. Optionally specify an index to access alternate greetings.',
        returns: 'Character greeting at the given index, or empty string if out of bounds.',
        exampleUsage: ['{{greeting}}', '{{greeting::0}}', '{{greeting::1}}'],
        handler: ({ env, unnamedArgs: [index] }) => {
            const i = Number(index ?? 0);
            if (i === 0) return env.character.firstMessage ?? '';
            const altGreetings = env.character.alternateGreetings;
            if (!Array.isArray(altGreetings)) return '';
            return altGreetings[i - 1] ?? '';
        },
    });

    // Character version macros (legacy variants and documented {{charVersion}})
    MacroRegistry.registerMacro('charVersion', {
        aliases: [
            { alias: 'version', visible: false }, // Legacy alias
            { alias: 'char_version', visible: false }, // Legacy underscore variant
        ],
        category: MacroCategory.CHARACTER,
        description: 'The character\'s version number.',
        returns: 'Character version number.',
        handler: ({ env }) => env.character.version ?? '',
    });

    // System / env extras macros (from MacroEnv.system / MacroEnv.extra)
    MacroRegistry.registerMacro('model', {
        category: MacroCategory.STATE,
        description: 'Model name for the currently selected API (Chat Completion or Chat Completion).',
        returns: 'Model name.',
        handler: ({ env }) => env.system.model,
    });

    MacroRegistry.registerMacro('original', {
        category: MacroCategory.CHARACTER,
        description: uiText('Original message content for {{original}} substitution in in character prompt overrides.'),
        returns: 'Original message content.',
        handler: ({ env }) => {
            const value = env.functions.original();
            return value;
        },
    });

    // Device / environment macros
    MacroRegistry.registerMacro('isMobile', {
        category: MacroCategory.STATE,
        description: '"true" if currently running in a mobile environment, "false" otherwise.',
        returns: 'Whether the environment is mobile.',
        returnType: MacroValueType.BOOLEAN,
        handler: ({ env }) => String(!!env.extra?.isMobile?.()),
    });
}
