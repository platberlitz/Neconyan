/**
 * Server-side macro host: environment snapshots, variable sinks, and the
 * registration entrypoint. All evaluation logic lives in public/ and is shared
 * with the browser; this file only supplies operation data.
 */
import { MacroEngine } from '../../public/scripts/macros/engine/MacroEngine.js';
import { MacroRegistry } from '../../public/scripts/macros/engine/MacroRegistry.js';
import { registerCoreMacros } from '../../public/scripts/macros/definitions/core-macros.js';
import { registerEnvMacros } from '../../public/scripts/macros/definitions/env-macros.js';
import { registerChatMacros } from '../../public/scripts/macros/definitions/chat-macros.js';
import { registerTimeMacros } from '../../public/scripts/macros/definitions/time-macros.js';
import { registerInstructMacros } from '../../public/scripts/macros/definitions/instruct-macros.js';
import { registerVariableMacros } from '../../public/scripts/macros/definitions/variable-macros.js';
import { registerStateMacros } from '../../public/scripts/macros/definitions/state-macros.js';
import { getStringHash } from '../../public/scripts/macro-primitives.js';
import { readVariableValue } from '../../public/scripts/slash-commands/SlashCommandRuntimeUtils.js';
import { parseTimestamp } from '../../public/scripts/message-timestamp.js';
import { moment } from './vendor.js';
import { evaluateLegacyMacros } from './legacy-macros.js';
import { assertServerMacroVocabulary } from './browser-only.js';
import { getCastMacroValues, normalizeMacroCastNames } from '../../public/scripts/character-cast.js';
import { enhancedMacroDefinitions } from './enhanced.js';
import { normaliseMacroState } from '../../public/scripts/extensions/third-party/MacroEnhanced/src/chat-state.js';
import { readGroupScene, readGroupSceneRules } from '../../public/scripts/group-chat-visibility.js';
import { heardBy } from '../../public/scripts/group-chat-heard-tools.js';

export { MacroEngine, MacroRegistry };
export {
    registerCoreMacros,
    registerEnvMacros,
    registerChatMacros,
    registerTimeMacros,
    registerInstructMacros,
    registerStateMacros,
    registerVariableMacros,
};

export { evaluateLegacyMacros } from './legacy-macros.js';
export { speakerMacroNames } from './speaker-names.js';

/** The page's scene macro data, read from a saved group chat. Lines the speaker missed read as unheard. */
function savedGroupScene(members, metadata, chat) {
    if (!Array.isArray(members) || !members.length) return null;
    const avatars = members.map(member => member.avatar);
    const names = new Map(members.map(member => [member.avatar, member.name]));
    const nameOf = avatar => names.get(avatar) ?? String(avatar).replace(/\.[^.]+$/, '');
    const scene = readGroupScene(metadata, avatars);
    const rules = readGroupSceneRules(metadata);
    return {
        present: avatars.filter(avatar => !scene.away.includes(avatar)).map(nameOf).join(', '),
        away: scene.away.map(nameOf).join(', '),
        location: scene.location,
        heard: messageId => {
            const message = chat?.[messageId];
            if (!message || message.extra?.group_scene_unheard) return '';
            return heardBy(message, avatars, rules).map(nameOf).join(', ');
        },
    };
}

let registered = false;
export function registerMacros() {
    if (registered) return;
    for (const register of [registerCoreMacros, registerEnvMacros, registerChatMacros, registerTimeMacros, registerInstructMacros, registerVariableMacros, registerStateMacros]) register();
    registered = true;
}

/** A private working copy; sinks persist writes without sharing account state. */
export function createMacroEnvironment(snapshot = {}, capabilities = {}, { readOnly = false, onVariableChange, onMetadataChange, dynamicMacros = {}, postProcess = x => x, asTyped = false } = {}) {
    registerMacros();
    // Only mutable macro state is copied; chat and configuration are read-only
    // operation snapshots. Capabilities may be supplied in extra or separately.
    const data = { ...snapshot, variables: structuredClone(snapshot.variables ?? {}), extra: {
        ...snapshot.extra,
        chatMetadata: structuredClone(snapshot.extra?.chatMetadata ?? {}),
        bannedWords: [...(snapshot.extra?.bannedWords ?? [])],
    } };
    let mutationError;
    const assertWritable = scope => {
        if (snapshot.writableScopes && (!snapshot.writableScopes.includes(scope) || readOnly)) {
            mutationError = Object.assign(new Error(readOnly
                ? 'Variable writes are not supported during the read-only World Info scan. Move the write to a preset prompt or a history message.'
                : 'Global variable writes cannot be saved with a Roleplay reply. Use a local chat variable instead.'),
            { status: 409, code: 'MACRO_WRITE_UNSUPPORTED' });
            throw mutationError;
        }
    };
    const makeScope = (scope) => {
        const values = Object.assign(Object.create(null), data.variables?.[scope]);
        data.variables[scope] = values;
        // A group speaker who missed a line reads Agent variables as empty, as in the page.
        const hidden = name => Boolean(snapshot.hiddenVariablePrefix) && String(name).startsWith(snapshot.hiddenVariablePrefix);
        const get = name => hidden(name) ? '' : readVariableValue(values[name]);
        const set = (name, value) => {
            assertWritable(scope);
            if (readOnly) return '';
            if (typeof name !== 'string' || !name) throw new Error('Variable name cannot be empty.');
            values[name] = value;
            onVariableChange?.({ scope, name, value, deleted: false });
            return value;
        };
        const add = (name, value) => {
            assertWritable(scope);
            if (readOnly) return '';
            const current = get(name) || 0;
            let array;
            try { array = JSON.parse(current); } catch { /* Non-array values use numeric or string addition. */ }
            if (Array.isArray(array)) {
                array.push(value);
                set(name, JSON.stringify(array));
                return array;
            }
            const increment = Number(value);
            const result = isNaN(increment) || isNaN(Number(current)) ? String(current || '') + value : Number(current) + increment;
            if (typeof result === 'number' && isNaN(result)) return '';
            set(name, result);
            return result;
        };
        return {
            get, set, add, inc: name => add(name, 1), dec: name => add(name, -1),
            has: name => !hidden(name) && Object.hasOwn(values, name),
            del: name => {
                assertWritable(scope);
                if (readOnly) return;
                delete values[name];
                onVariableChange?.({ scope, name, deleted: true });
            },
        };
    };
    const suppliedMacros = Object.fromEntries(Object.entries({ ...(snapshot.dynamicMacros ?? {}), ...dynamicMacros })
        .map(([key, value]) => [String(key).toLowerCase(), value]));
    const enhanced = snapshot.macroEnhanced?.enabled !== false && data.extra.powerUser?.experimental_macro_engine !== false;
    const enhancedDefinitions = enhanced ? enhancedMacroDefinitions() : {};
    const syntax = snapshot.macroEnhanced?.syntax ?? snapshot.browserMacroSyntax ?? {};
    const enhancedSyntax = { compatExpressions: enhanced && Boolean(syntax.compatExpressions), fixImportedSyntax: enhanced && Boolean(syntax.fixImportedSyntax) };
    let enhancedState = data.extra.chatMetadata.MacroEnhanced
        ? normaliseMacroState(data.extra.chatMetadata.MacroEnhanced) : null;
    let enhancedWritten = false;
    const env = {
        content: data.content ?? '',
        contentHash: getStringHash(data.content ?? ''),
        names: { ...(data.names ?? {}), cast: normalizeMacroCastNames(data.names?.cast) },
        character: data.character ?? {},
        system: data.system ?? {},
        functions: {
            postProcess,
        },
        asTyped,
        // Request-local dynamic macros may travel either with the snapshot itself
        // (a saved roleplay capture) or as explicit options; the explicit option
        // wins on a shared name so the caller keeps control.
        dynamicMacros: { ...enhancedDefinitions, ...suppliedMacros },
        extra: {
            chat: [], extensionPrompts: {},
            getInput: () => '', getCurrentChatId: () => data.chatId ?? '',
            getFirstDisplayedMessageId: () => null, populateEnv: () => {},
            timestampToMoment: timestamp => {
                const parsed = parseTimestamp(timestamp);
                return parsed ? moment(parsed).locale(data.extra.locale ?? 'en') : moment.invalid();
            },
            ...data.extra,
            ...capabilities,
            groupScene: data.extra.groupScene ?? savedGroupScene(data.groupMembers, data.extra.chatMetadata, data.extra.chat),
            powerUser: { ...data.extra.powerUser, instruct: data.extra.powerUser?.instruct ?? {},
                sysprompt: data.extra.powerUser?.sysprompt ?? {}, context: data.extra.powerUser?.context ?? {} },
            variables: { local: makeScope('local'), global: makeScope('global') },
            meLocalVariables: data.variables.local,
            mePronouns: snapshot.macroEnhanced?.pronouns ?? {},
            meSyntax: enhancedSyntax,
            meExpanding: new Set(), meLooping: new Set(),
            resolveEnhancedState: ({ write }) => {
                if (write) {
                    assertWritable('local');
                    enhancedState ??= normaliseMacroState();
                    env.extra.chatMetadata.MacroEnhanced = enhancedState;
                    enhancedWritten = true;
                }
                return { state: enhancedState, mode: 'sandbox', chatOpen: true };
            },
            setChatIdHash: value => {
                env.extra.chatMetadata.chat_id_hash = value;
                if (!readOnly) onMetadataChange?.({ key: 'chat_id_hash', value });
            },
        },
    };
    // Each string has its own deterministic pick seed and one-shot original,
    // while variables and mutation sinks remain shared within the operation.
    env.fork = () => createMacroEnvironment({ ...data, names: env.names, character: env.character, system: env.system,
        extra: { ...data.extra, powerUser: env.extra.powerUser, mainApi: env.extra.mainApi } }, capabilities, { readOnly, dynamicMacros, postProcess, asTyped });
    env.captureState = () => structuredClone({ variables: data.variables,
        chatMetadata: env.extra.chatMetadata, bannedWords: env.extra.bannedWords });
    // Only Roleplay execution opts in: there a missing page capture refuses instead
    // of sending a literal placeholder. Forks keep the flag through the snapshot.
    const bundledPolicy = { requireBundled: snapshot.requireBundledMacros === true };
    const evaluateContent = (content, { legacy = false, strictCapabilities = false, original: suppliedOriginal, postProcess: suppliedPostProcess } = {}) => {
        // Conversation asks for what a saved profile gets: a macro the server cannot run stays as typed instead of refusing the reply.
        strictCapabilities = Boolean(snapshot.writableScopes) || (strictCapabilities && !asTyped);
        // Callers also attach operation context after creating the environment.
        // Legacy mode excludes only our built-ins, keeping those late additions
        // and explicit overrides just as it did before Enhanced support.
        const activeMacros = legacy ? Object.fromEntries(Object.entries(env.dynamicMacros).filter(([name, value]) =>
            !Object.hasOwn(enhancedDefinitions, name) || value !== enhancedDefinitions[name] || Object.hasOwn(suppliedMacros, name))) : env.dynamicMacros;
        const unsupportedSyntax = enhanced && !legacy ? {} : snapshot.browserMacroSyntax;
        if (strictCapabilities) assertServerMacroVocabulary(content, activeMacros, snapshot.browserMacros, unsupportedSyntax, bundledPolicy);
        let unavailable;
        const extra = { ...env.extra };
        const missing = name => () => {
            unavailable = Object.assign(new Error(`The ${name} macro requires unavailable browser context.`), { status: 409 });
            throw unavailable;
        };
        if (strictCapabilities) {
            extra.assertMacroVocabulary = (text, macros = activeMacros) => {
                try {
                    assertServerMacroVocabulary(text, macros, snapshot.browserMacros, {}, bundledPolicy);
                } catch (error) {
                    mutationError = error;
                    throw error;
                }
            };
            extra.assertMacroCondition = condition => {
                if (!/^[\w-]+$/.test(condition)) return;
                extra.assertMacroVocabulary(`{{${condition}}}`);
            };
            for (const [key, name] of Object.entries({ isMobile: 'isMobile', findExtension: 'hasExtension', getInput: 'input',
                getFirstDisplayedMessageId: 'firstDisplayedMessageId', parseMesExamples: 'mesExamples', formatInstructModeExamples: 'mesExamples' })) {
                if (!Object.hasOwn(capabilities, key) && !Object.hasOwn(snapshot.extra || {}, key)) extra[key] = missing(name);
            }
        }
        let original = suppliedOriginal ?? data.original;
        const functions = { ...env.functions, ...(suppliedPostProcess ? { postProcess: suppliedPostProcess } : {}) };
        if (typeof original === 'string') functions.original = () => { const value = original; original = ''; return value; };
        if (legacy) {
            const fields = env.character;
            const values = {
                charPrompt: fields.charPrompt ?? '', charInstruction: fields.charInstruction ?? '', charJailbreak: fields.charInstruction ?? '',
                description: fields.description ?? '', personality: fields.personality ?? '', scenario: fields.scenario ?? '', persona: fields.persona ?? '',
                mesExamplesRaw: fields.mesExamplesRaw ?? '', charVersion: fields.version ?? '', char_version: fields.version ?? '',
                charDepthPrompt: fields.charDepthPrompt ?? '', creatorNotes: fields.creatorNotes ?? '',
                ...env.names, ...getCastMacroValues(env.names.cast, env.names.char),
                charIfNotGroup: env.names.group ?? env.names.char, model: env.system.model,
                isMobile: () => String(Boolean(extra.isMobile?.())),
                ...activeMacros,
            };
            if (functions.original) values.original = functions.original;
            if (strictCapabilities) values.mesExamples = () => {
                const instruct = extra.mainApi !== 'openai' && Boolean(extra.powerUser.instruct.enabled);
                const examples = extra.parseMesExamples(fields.mesExamplesRaw ?? '', instruct);
                return (instruct ? extra.formatInstructModeExamples(examples, env.names.user, env.names.char) : examples).join('');
            };
            const result = evaluateLegacyMacros(content, values, extra, suppliedPostProcess ?? postProcess);
            if (unavailable) throw unavailable;
            if (mutationError) throw mutationError;
            if (strictCapabilities) assertServerMacroVocabulary(result, activeMacros, snapshot.browserMacros, unsupportedSyntax, bundledPolicy);
            return result;
        }
        const result = MacroEngine.evaluate(content, { ...env, extra, content, contentHash: getStringHash(content), functions });
        if (unavailable) throw unavailable;
        if (mutationError) throw mutationError;
        if (strictCapabilities) assertServerMacroVocabulary(result, activeMacros, snapshot.browserMacros, unsupportedSyntax, bundledPolicy);
        return result;
    };
    let evaluationDepth = 0;
    env.evaluate = (...args) => {
        if (evaluationDepth === 0) mutationError = undefined;
        evaluationDepth++;
        try {
            const result = evaluateContent(...args);
            if (mutationError) throw mutationError;
            if (evaluationDepth === 1 && enhancedWritten) {
                enhancedWritten = false;
                if (!readOnly) onMetadataChange?.({ key: 'MacroEnhanced', value: structuredClone(enhancedState) });
            }
            return result;
        } catch (error) {
            // The shared evaluator catches handler errors. Keep a nested server
            // policy failure visible to the outer operation even after that catch.
            if (['MACRO_BROWSER_ONLY', 'MACRO_WRITE_UNSUPPORTED', 'MACRO_BUNDLED_MISSING'].includes(error?.code)) mutationError = error;
            throw error;
        } finally {
            evaluationDepth--;
        }
    };
    return env;
}
