import { formatLocaleSlots } from '../../../../localization-format.js';
import { isEngineAvailable } from './engine-gate.js';
import { getRegisteredNames } from './registration.js';
import { getChatState, peekChatState, touchChatState } from './chat-state.js';
import { findEntry } from './lorebook-cache.js';
import { truncateText } from './utility-impl.js';
import { SCOPE_BROWSER, SCOPE_CHARACTER, SCOPE_CHAT, SCOPE_GLOBAL, createDef, getAllCustomNames, getBrowserStoreProblem, getDefsForScope, saveDefsForScope, validateDef } from './custom/store.js';
import { getRegisteredCustomNames, syncRegistrations } from './custom/registrar.js';
import { resolveDefineArgs } from './custom/define-args.js';
import { scopeAvailability } from './custom/scopes.js';
import { createSandbox, applySandboxEnvironment } from './workbench/sandbox.js';
import { openWorkbench } from './workbench/panel.js';
import { exportPack } from './custom/pack.js';
import { clearCommandDocs, recordCommand } from './catalog.js';
import { withReadOnlyVariables } from '../../../../variable-read-only.js';
import { uiText } from '../../../../ui-text.js';

let commandsRegistered = false;
let extensionActive = true;
let registeredParser = null;
const registeredCommandNames = new Set();

export function setCommandsActive(value) {
    extensionActive = !!value;
}

const INACTIVE = 'Macro Enhanced is inactive.';
const ENGINE_OFF = 'Macro Enhanced needs the New macro engine turned on. Open Settings, then Advanced, then Prompt context, then New macro engine.';

function evaluateWithEngine(text, dynamicMacros = {}, sandbox = null) {
    const ctx = SillyTavern.getContext();
    const env = ctx.macros.envBuilder.buildFromRawEnv({
        content: text,
        replaceCharacterCard: true,
        dynamicMacros,
        postProcessFn: (x) => x,
    });
    if (sandbox) {
        applySandboxEnvironment(env, sandbox);
    }
    return ctx.macros.engine.evaluate(text, env);
}

/**
 * Registers the slash commands. Retried from lifecycle events; a failed attempt
 * does not consume the flag (PromptTags pattern).
 */
export function registerCommands() {
    let ctx;
    try {
        ctx = SillyTavern.getContext();
    } catch {
        return false;
    }

    const { SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, ARGUMENT_TYPE } = ctx;
    if (!SlashCommandParser || !SlashCommand || !SlashCommandArgument || !SlashCommandNamedArgument || !ARGUMENT_TYPE) {
        console.warn('[Macro Enhanced] Slash command API unavailable; commands not registered.');
        return false;
    }

    if (registeredParser !== SlashCommandParser) {
        registeredParser = SlashCommandParser;
        registeredCommandNames.clear();
        clearCommandDocs();
        commandsRegistered = false;
    }
    if (commandsRegistered) {
        return true;
    }

    const registerCommand = (command) => {
        if (registeredCommandNames.has(command.name)) {
            return;
        }
        SlashCommandParser.addCommandObject(command);
        registeredCommandNames.add(command.name);
        recordCommand(command);
    };

    try {
        registerCommand(SlashCommand.fromProps({
            name: 'me-workbench',
            callback: () => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                if (!isEngineAvailable()) {
                    return ENGINE_OFF;
                }
                openWorkbench();
                return '';
            },
            helpString: 'Opens the Macro Enhanced page at the Playground: a sandboxed preview of macro text that changes no real variables.',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-eval',
            callback: (named, unnamed) => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                if (!isEngineAvailable()) {
                    return ENGINE_OFF;
                }
                const text = String(unnamed ?? '');
                if (!text) {
                    return '';
                }
                const sandboxed = String(named?.sandbox ?? 'true').toLowerCase() !== 'false';
                if (!sandboxed) {
                    return evaluateWithEngine(text);
                }
                const liveCtx = SillyTavern.getContext();
                const sandbox = createSandbox({
                    getLocalStore: () => liveCtx.chatMetadata?.variables ?? {},
                    getGlobalStore: () => liveCtx.extensionSettings?.variables?.global ?? {},
                    getChatState: () => peekChatState(),
                });
                return withReadOnlyVariables(() => sandbox.run(
                    (input, dynamicMacros) => evaluateWithEngine(input, dynamicMacros, sandbox),
                    text));
            },
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'sandbox',
                    description: 'Set to false to let variable changes apply for real.',
                    typeList: [ARGUMENT_TYPE.BOOLEAN],
                    defaultValue: 'true',
                    isRequired: false,
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(uiText('the text to evaluate'), [ARGUMENT_TYPE.STRING], true, false),
            ],
            returns: uiText('the text with all macros resolved'),
            helpString: uiText('Evaluates text through the macro engine. Sandboxed by default: variable macros do not change real variables. Example:') + ' <code>/me-eval {{calc::2^10}}</code>',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-lore',
            callback: (named, unnamed) => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                const liveCtx = SillyTavern.getContext();
                const entryName = String(unnamed ?? '').trim();
                if (!entryName) {
                    return 'Usage: /me-lore [book=name] entry title';
                }
                const bookName = named?.book ? String(named.book) : undefined;
                const { entry, missing } = findEntry(liveCtx, entryName, bookName);
                if (!entry) {
                    if (!missing.length) return `No entry named "${entryName}" found.`;
                    const { translate = text => text } = liveCtx;
                    const language = liveCtx.getCurrentLocale?.()?.split('-')[0];
                    // These shipped captions use a neutral noun, or a verb that agrees with this list.
                    // Other older translations show both noun endings (for example, "Lorebook(s)").
                    const compatible = ['it', 'ja', 'ko', 'th', 'vi', 'zh'].includes(language)
                        || (language === 'ru' && missing.length > 1)
                        || (language === 'uk' && missing.length === 1);
                    return formatLocaleSlots(translate('Still loading: ${0}. Try again when the lorebooks have loaded.',
                        'scoped.macro_enhanced.lore_loading', { fallbackKey: compatible ? 'Lorebook(s) still loading: ${0}. try again.' : undefined }), missing.join(', '));
                }
                return String(entry.content ?? '');
            },
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'book',
                    description: 'A specific lorebook name.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(uiText('entry title or uid'), [ARGUMENT_TYPE.STRING], true, false),
            ],
            returns: uiText('the raw content of the lorebook entry'),
            helpString: uiText('Returns a lorebook entry\'s content. Example:') + ' <code>/me-lore Backstory</code>',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-unfreeze',
            callback: (named, unnamed) => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                const state = peekChatState();
                if (!state) {
                    const live = SillyTavern.getContext();
                    return live.chatMetadata && live.chatId !== undefined && live.chatId !== null
                        ? 'Nothing is frozen in this chat.'
                        : 'No chat is loaded.';
                }
                // kind label (user-facing) -> property on the chat state.
                const kinds = { freeze: 'frozen', sticky: 'sticky', daily: 'daily', roll: 'rolls' };
                if (String(named?.all ?? '').toLowerCase() === 'true') {
                    let cleared = 0;
                    for (const prop of Object.values(kinds)) {
                        cleared += Object.keys(state[prop] ?? {}).length;
                        state[prop] = {};
                    }
                    touchChatState();
                    return cleared === 1
                        ? `Cleared ${cleared} stored value in this chat.`
                        : `Cleared ${cleared} stored values in this chat.`;
                }
                const key = String(named?.key ?? unnamed ?? '').trim();
                if (!key) {
                    const lines = [];
                    for (const [label, prop] of Object.entries(kinds)) {
                        const entries = Object.entries(state[prop] ?? {});
                        if (entries.length) {
                            lines.push(`${label}: ${entries.map(([entryKey, entry]) =>
                                `${entryKey} = ${truncateText(String(entry?.value ?? ''), 40)}`).join(' | ')}`);
                        }
                    }
                    return lines.length ? lines.join('\n') : 'Nothing is frozen in this chat.';
                }
                const kindArg = String(named?.kind ?? 'any').toLowerCase();
                let removed = 0;
                for (const [label, prop] of Object.entries(kinds)) {
                    if (kindArg !== 'any' && kindArg !== label) {
                        continue;
                    }
                    if (state[prop] && Object.hasOwn(state[prop], key)) {
                        delete state[prop][key];
                        removed++;
                    }
                }
                if (removed) {
                    touchChatState('values');
                    return `Unfroze "${key}". It will re-evaluate next time.`;
                }
                return `No stored value named "${key}" in this chat.`;
            },
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'The stored key to remove (same as the unnamed argument).',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'kind',
                    description: 'Limit to one kind: freeze, sticky, daily or roll.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: 'any',
                    enumList: ['any', 'freeze', 'sticky', 'daily', 'roll'],
                    isRequired: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'all',
                    description: 'Set to true to clear every stored value in this chat.',
                    typeList: [ARGUMENT_TYPE.BOOLEAN],
                    defaultValue: 'false',
                    isRequired: false,
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(uiText('the stored key to remove (leave empty to list everything)'), [ARGUMENT_TYPE.STRING], false, false),
            ],
            returns: uiText('a confirmation, or the list of stored values'),
            helpString: uiText('Lists or removes values saved by {{freeze}}, {{sticky}}, {{daily}} and {{rollonce}} in this chat. Examples:') + ' <code>/me-unfreeze</code>, <code>/me-unfreeze opening-weather</code>, <code>/me-unfreeze all=true</code>',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-chatvar',
            callback: (named, unnamed) => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                const state = peekChatState();
                if (!state) {
                    const live = SillyTavern.getContext();
                    return live.chatMetadata && live.chatId !== undefined && live.chatId !== null
                        ? 'No chat variables are set in this chat.'
                        : 'No chat is loaded.';
                }
                const vars = state.chatVars ?? {};
                const key = String(named?.key ?? unnamed ?? '').trim();

                if (String(named?.delete ?? '').toLowerCase() === 'true') {
                    if (!key) {
                        return 'Name which chat variable to delete.';
                    }
                    if (!Object.hasOwn(vars, key)) {
                        return `No chat variable named "${key}".`;
                    }
                    delete vars[key];
                    touchChatState('values');
                    return `Deleted chat variable "${key}".`;
                }

                if (named?.value !== undefined) {
                    if (!key) {
                        return 'Name which chat variable to set.';
                    }
                    const live = getChatState();
                    if (!live) {
                        return 'No chat is loaded.';
                    }
                    live.chatVars[key] = String(named.value);
                    touchChatState('values');
                    return `Set "${key}" to ${truncateText(String(named.value), 40)}.`;
                }

                if (key) {
                    return Object.hasOwn(vars, key) ? String(vars[key]) : '';
                }

                const prefix = String(named?.prefix ?? '');
                const entries = Object.entries(vars)
                    .filter(([name]) => name.startsWith(prefix))
                    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
                if (!entries.length) {
                    return prefix
                        ? `No chat variables start with "${prefix}".`
                        : 'No chat variables are set in this chat.';
                }
                return entries.map(([name, value]) => `${name} = ${truncateText(String(value), 60)}`).join('\n');
            },
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'The chat variable to read, set or delete (same as the unnamed argument).',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'value',
                    description: 'Set the chat variable to this value.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'prefix',
                    description: 'When listing, show only names starting with this.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'delete',
                    description: 'Set to true to remove the named chat variable.',
                    typeList: [ARGUMENT_TYPE.BOOLEAN],
                    defaultValue: 'false',
                    isRequired: false,
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(uiText('the chat variable to read (leave empty to list them all)'), [ARGUMENT_TYPE.STRING], false, false),
            ],
            returns: uiText('the value, the list of chat variables, or a confirmation'),
            helpString: uiText('Reads, sets, lists or deletes the chat variables used by {{setchatvar}} and {{foreachChatVar}}. These are a separate store from the host\'s own chat variables, so the built-in /getchatvar does not see them. Examples:') + ' <code>/me-chatvar</code>, <code>/me-chatvar prefix=satiety_</code>, <code>/me-chatvar key=day value=3</code>, <code>/me-chatvar key=satiety_ren delete=true</code>',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-audit',
            callback: async () => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                let sandboxEvaluate;
                if (isEngineAvailable()) {
                    const liveCtx = SillyTavern.getContext();
                    const sandbox = createSandbox({
                        getLocalStore: () => liveCtx.chatMetadata?.variables ?? {},
                        getGlobalStore: () => liveCtx.extensionSettings?.variables?.global ?? {},
                        getChatState: () => peekChatState(),
                    });
                    sandboxEvaluate = (text) => withReadOnlyVariables(() => sandbox.run(
                        (input, dynamicMacros) => evaluateWithEngine(input, dynamicMacros, sandbox),
                        text));
                }
                // Only this command and the lazily loaded Auditor tab need it, so it stays out of start-up.
                const { formatAuditReport, runAudit } = await import('./auditor/audit.js');
                const report = await runAudit({ sandboxEvaluate });
                return formatAuditReport(report);
            },
            returns: uiText('a cache-audit report'),
            helpString: 'Scans presets, character card, persona, lorebooks and recent chat for macros that break the prompt-caching discount. Same report as the Cache audit card on This chat.',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-define',
            callback: async (named, unnamed) => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                const liveCtx = SillyTavern.getContext();
                const name = String(named?.name ?? '').trim();
                const template = String(unnamed ?? '');
                if (!name || !template) {
                    return 'Usage: /me-define name=mymacro [args=a,b] [scope=global|browser|character|chat] the template text';
                }
                const scopeRaw = String(named?.scope ?? SCOPE_GLOBAL).toLowerCase();
                const scope = [SCOPE_GLOBAL, SCOPE_BROWSER, SCOPE_CHARACTER, SCOPE_CHAT].includes(scopeRaw) ? scopeRaw : SCOPE_GLOBAL;
                const availability = scopeAvailability(liveCtx);
                if (!availability[scope].available) {
                    return availability[scope].reason;
                }

                const defs = getDefsForScope(scope);
                const existing = defs.find(def => def.name.toLowerCase() === name.toLowerCase());
                // Omitting args= updates the template and leaves the saved argument
                // list alone. Passing args= replaces it.
                const args = resolveDefineArgs(named?.args, existing?.args);
                const def = createDef({ ...(existing ?? {}), name, template, args });

                const siblings = defs.filter(other => other.id !== def.id);
                const errors = validateDef(def, { siblings, registry: liveCtx.macros?.registry, customNames: getAllCustomNames() })
                    .filter(problem => !(existing && problem.includes('already exists')));
                if (errors.length) {
                    return errors.join(' ');
                }

                const nextDefs = [...siblings, def];
                try {
                    await saveDefsForScope(scope, nextDefs);
                } catch (error) {
                    return `Could not save {{${name}}}: ${error?.message ?? error}`;
                }
                syncRegistrations();
                return `Macro {{${name}}} ${existing ? 'updated' : 'created'} (${scope}).`;
            },
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'name',
                    description: uiText('The macro name (used as {{name}}).'),
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'args',
                    description: 'Comma-separated argument names.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'scope',
                    description: 'global (default), browser (this device and account), character, or chat (this chat only).',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: SCOPE_GLOBAL,
                    enumList: [SCOPE_GLOBAL, SCOPE_BROWSER, SCOPE_CHARACTER, SCOPE_CHAT],
                    isRequired: false,
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(uiText('the template the macro expands to'), [ARGUMENT_TYPE.STRING], true, false),
            ],
            returns: uiText('a confirmation message'),
            helpString: uiText('Creates or updates a custom macro. Leaving args= out keeps the saved arguments. Example:') + ' <code>/me-define name=greet args=who Hello {{who}}, it is {{time}}!</code>',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-undefine',
            callback: async (_named, unnamed) => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                const name = String(unnamed ?? '').trim().toLowerCase();
                if (!name) {
                    return 'Usage: /me-undefine name';
                }
                let removed = false;
                let browserProblem = getBrowserStoreProblem();
                for (const scope of [SCOPE_GLOBAL, SCOPE_BROWSER, SCOPE_CHARACTER, SCOPE_CHAT]) {
                    let defs;
                    try {
                        defs = getDefsForScope(scope);
                    } catch (error) {
                        if (scope === SCOPE_BROWSER) {
                            browserProblem = error?.message ?? String(error);
                        }
                        continue;
                    }
                    if (!defs.some(def => def.name.toLowerCase() === name)) {
                        continue;
                    }
                    await saveDefsForScope(scope, defs.filter(def => def.name.toLowerCase() !== name));
                    removed = true;
                }
                syncRegistrations();
                if (removed) {
                    return browserProblem
                        ? `Macro {{${name}}} removed from the readable scopes. ${browserProblem}`
                        : `Macro {{${name}}} removed.`;
                }
                return browserProblem || `No custom macro named {{${name}}}.`;
            },
            unnamedArgumentList: [
                new SlashCommandArgument(uiText('the macro name to remove'), [ARGUMENT_TYPE.STRING], true, false),
            ],
            returns: uiText('a confirmation message'),
            helpString: 'Removes a custom macro (from every scope it appears in).',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-export',
            callback: (named) => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                const scopeRaw = String(named?.scope ?? SCOPE_GLOBAL).toLowerCase();
                const scope = [SCOPE_GLOBAL, SCOPE_BROWSER, SCOPE_CHARACTER, SCOPE_CHAT].includes(scopeRaw) ? scopeRaw : SCOPE_GLOBAL;
                if (scope === SCOPE_BROWSER) {
                    const problem = getBrowserStoreProblem();
                    if (problem) {
                        return `Could not read This browser macros: ${problem}`;
                    }
                }
                let defs;
                try {
                    defs = getDefsForScope(scope);
                } catch (error) {
                    return `Could not read the ${scope} scope: ${error?.message ?? error}`;
                }
                if (!defs.length) {
                    return `No custom macros in the ${scope} scope.`;
                }
                return JSON.stringify(exportPack(defs, { exportedAt: new Date().toISOString() }), null, 2);
            },
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'scope',
                    description: 'global (default), browser, character, or chat.',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: SCOPE_GLOBAL,
                    enumList: [SCOPE_GLOBAL, SCOPE_BROWSER, SCOPE_CHARACTER, SCOPE_CHAT],
                    isRequired: false,
                }),
            ],
            returns: uiText('the scope\'s custom macros as shareable pack JSON'),
            helpString: 'Exports custom macros as pack JSON. The My macros tab has matching file download and upload buttons.',
        }));

        registerCommand(SlashCommand.fromProps({
            name: 'me-macros',
            callback: () => {
                if (!extensionActive) {
                    return INACTIVE;
                }
                const names = getRegisteredNames().sort();
                const custom = getRegisteredCustomNames().sort();
                return [
                    `Registered (${names.length}): ${names.map(name => `{{${name}}}`).join(', ')}`,
                    custom.length ? `Custom (${custom.length}): ${custom.map(name => `{{${name}}}`).join(', ')}` : '',
                ].filter(Boolean).join('\n');
            },
            returns: uiText('the names of all macros this extension registered'),
            helpString: 'Lists every macro Macro Enhanced has registered (debug aid).',
        }));

        commandsRegistered = true;
        return true;
    } catch (error) {
        console.error('[Macro Enhanced] Failed to register slash commands.', error);
        return false;
    }
}
