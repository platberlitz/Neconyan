/**
 * JanitorAI-style pronoun macros, for your persona and for the character.
 *
 * Cards written on JanitorAI say "{{sub}} adjusted {{poss}} coat" so they read
 * correctly whoever is chatting. Nothing in Neconyan knows those names, or
 * holds a pronoun anywhere, so imported cards leak the literal text into the
 * prompt. This pack registers the five JanitorAI names against your persona and
 * a matching char* set against the character.
 *
 * Pronouns are read from the most specific place that has them: a
 * {{setpronouns}} override in this chat, then the persona setting or the card,
 * then they/them.
 */
import { safeRegister as defaultRegister } from './registration.js';
import { MODULE_NAME, getSettings, saveSettings } from './settings.js';
import { peekChatState, resolveMacroState, touchChatState } from './chat-state.js';
import { notifyMacroDataChanged } from './data-events.js';
import { capitalizeText } from './utility-impl.js';
import { DEFAULT_SPEC, PRONOUN_SLOTS, defaultPronounSet, parsePronounSet } from './pronoun-impl.js';
import { uiText } from '../../../../ui-text.js';

export const CATEGORY_PRONOUN = 'enhanced-pronoun';

/**
 * Pronoun macros that WRITE persistent chat state. Like the state and chat-var
 * packs, each must honour env.extra.meSandboxState so the Workbench never
 * touches real data.
 */
export const PRONOUN_STATEFUL_MACRO_NAMES = Object.freeze(['setpronouns', 'setcharpronouns']);

/** The two things that can have pronouns. `prefix` builds every macro name; the rest describes their macros. */
export const SUBJECTS = Object.freeze({
    user: {
        key: 'user',
        prefix: '',
        setDescription: uiText('The pronoun set in effect for your persona, for stating it outright in a description.'),
        verbDescription: uiText('Picks the verb form that agrees with your persona\'s pronouns, so "she is" and "they are" both come out right.'),
        overrideDescription: uiText('Overrides your persona\'s pronouns for this chat only, leaving the saved setting alone. Writes nothing to the prompt.'),
    },
    char: {
        key: 'char',
        prefix: 'char',
        setDescription: uiText('The pronoun set in effect for the character, for stating it outright in a description.'),
        verbDescription: uiText('Picks the verb form that agrees with the character\'s pronouns, so "she is" and "they are" both come out right.'),
        overrideDescription: uiText('Overrides the character\'s pronouns for this chat only, leaving the saved setting alone. Writes nothing to the prompt.'),
    },
});

/** What the reference says about each slot: one description per subject, and the return value they share. */
const SLOT_DOCS = Object.freeze({
    sub: {
        user: uiText('The subject pronoun for your persona (she, he, they). Capitalize the macro to capitalize the result.'),
        char: uiText('The subject pronoun for the character (she, he, they). Capitalize the macro to capitalize the result.'),
        returns: uiText('the subject pronoun, or the they/them form when none is set'),
    },
    obj: {
        user: uiText('The object pronoun for your persona (her, him, them). Capitalize the macro to capitalize the result.'),
        char: uiText('The object pronoun for the character (her, him, them). Capitalize the macro to capitalize the result.'),
        returns: uiText('the object pronoun, or the they/them form when none is set'),
    },
    poss: {
        user: uiText('The possessive pronoun for your persona (her, his, their). Capitalize the macro to capitalize the result.'),
        char: uiText('The possessive pronoun for the character (her, his, their). Capitalize the macro to capitalize the result.'),
        returns: uiText('the possessive pronoun, or the they/them form when none is set'),
    },
    poss_p: {
        user: uiText('The standalone possessive pronoun for your persona (hers, his, theirs). Capitalize the macro to capitalize the result.'),
        char: uiText('The standalone possessive pronoun for the character (hers, his, theirs). Capitalize the macro to capitalize the result.'),
        returns: uiText('the standalone possessive pronoun, or the they/them form when none is set'),
    },
    ref: {
        user: uiText('The reflexive pronoun for your persona (herself, himself, themself). Capitalize the macro to capitalize the result.'),
        char: uiText('The reflexive pronoun for the character (herself, himself, themself). Capitalize the macro to capitalize the result.'),
        returns: uiText('the reflexive pronoun, or the they/them form when none is set'),
    },
});

const PRESET_HINT = 'she/her, he/him, they/them, it/its, or all five forms separated by "/"';

// ---------- change notices ----------

// The settings drawer and the Persona page both edit the same saved value, so
// every write announces itself here and each view redraws from storage.
const changeListeners = new Set();

/**
 * Calls `listener({ subject, source })` after any pronoun value is saved or a
 * chat override changes. `source` is whatever the writer passed, so a view can
 * skip redrawing itself while someone is typing in it.
 *
 * @param {(change: { subject: string, source: unknown }) => void} listener
 * @returns {() => void} Unsubscribe.
 */
export function onPronounsChanged(listener) {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

function notifyPronounsChanged(subject, source) {
    for (const listener of [...changeListeners]) {
        try {
            listener({ subject, source });
        } catch (error) {
            console.error('[MacroEnhanced] pronoun change listener failed', error);
        }
    }
}

// ---------- storage ----------

/** The per-chat override map, created lazily inside the given state. Null when there is no state. */
function overrides(state) {
    if (!state) {
        return null;
    }
    if (!state.pronouns || typeof state.pronouns !== 'object') {
        state.pronouns = { user: '', char: '' };
    }
    return state.pronouns;
}

/** The spec saved against the active persona, or '' when none is set. */
export function getPersonaSpec() {
    const ctx = SillyTavern.getContext();
    return String(getSettings().pronouns.personas[ctx.userAvatar] ?? '');
}

export function savePersonaSpec(spec, { source, avatarId } = {}) {
    const ctx = SillyTavern.getContext();
    const avatar = avatarId ?? ctx.userAvatar;
    if (!avatar) {
        throw new Error('No persona is selected.');
    }
    const personas = getSettings().pronouns.personas;
    const next = String(spec ?? '').trim();
    if (next) {
        personas[avatar] = next;
    } else {
        delete personas[avatar];
    }
    saveSettings();
    notifyMacroDataChanged('pronouns');
    notifyPronounsChanged(SUBJECTS.user.key, source);
}

/** The spec saved on the active character's card, or '' when none is set. */
export function getCharacterSpec() {
    const ctx = SillyTavern.getContext();
    if (ctx.groupId) {
        return '';
    }
    const character = ctx.characters?.[ctx.characterId];
    return String(character?.data?.extensions?.[MODULE_NAME]?.pronouns ?? '');
}

export async function saveCharacterSpec(spec, { source, characterId } = {}) {
    const ctx = SillyTavern.getContext();
    const id = characterId ?? ctx.characterId;
    if (id === undefined || id === null) {
        throw new Error('No character selected.');
    }
    if (characterId === undefined && ctx.groupId) {
        throw new Error('Group chats have no single character card.');
    }
    const character = ctx.characters?.[id];
    if (!character) {
        throw new Error('That character is no longer available.');
    }
    // writeExtensionField replaces the whole MacroEnhanced field, so everything
    // already on the card has to be carried over. Without the spread this wipes
    // the card's custom macros.
    const existing = character.data?.extensions?.[MODULE_NAME] ?? {};
    await ctx.writeExtensionField(id, MODULE_NAME, { ...existing, pronouns: String(spec ?? '').trim() });
    notifyMacroDataChanged('pronouns');
    notifyPronounsChanged(SUBJECTS.char.key, source);
}

/** The saved spec for a subject, ignoring any chat override. */
export function getStoredSpec(subject) {
    return subject.key === 'user' ? getPersonaSpec() : getCharacterSpec();
}

/** The chat-scoped override for a subject, or '' when there is none. */
export function getOverrideSpec(subject) {
    return String(peekChatState()?.pronouns?.[subject.key] ?? '').trim();
}

/** Clears a chat override, so the saved setting applies again. */
export function clearOverride(subject, { source } = {}) {
    const map = overrides(peekChatState());
    if (map) {
        map[subject.key] = '';
        touchChatState('pronouns');
        notifyPronounsChanged(subject.key, source);
    }
}

/**
 * The pronoun set in effect for a subject: a {{setpronouns}} override for this
 * chat wins, then the saved persona setting or card value, then they/them.
 *
 * ponytail: in a group chat ctx.characterId is undefined, so the character side
 * falls back to the default. Per-member pronouns need a member picker in the UI
 * and a keyed store. worth it only if someone actually runs into it.
 */
export function resolveSet(subject, { env, warn } = {}) {
    const { state } = resolveMacroState(env);
    const override = String(state?.pronouns?.[subject.key] ?? '').trim();
    const stored = env?.extra?.mePronouns ? String(env.extra.mePronouns[subject.key] ?? '') : getStoredSpec(subject);
    const spec = override || stored.trim();
    const set = parsePronounSet(spec);
    if (!set) {
        warn?.(`"${spec}" is not a pronoun set. Use ${PRESET_HINT}. Falling back to ${DEFAULT_SPEC}.`);
        return defaultPronounSet();
    }
    return set;
}

// ---------- capitalization ----------

/**
 * Whether the author typed the macro capitalized. The host registry lowercases
 * every lookup and refuses an alias that differs from its macro only in case, so
 * {{Sub}} already lands on {{sub}}'s handler and ctx.raw is the only place the
 * spelling that was actually typed survives.
 *
 * ponytail: if the engine ever stops exposing the raw inner text this quietly
 * stops capitalizing rather than breaking; {{capitalize::{{sub}}}} still works.
 */
function invokedCapitalized(ctx) {
    const first = String(ctx.raw ?? '').match(/[A-Za-z]/)?.[0] ?? '';
    return first !== '' && first === first.toUpperCase();
}

function cased(ctx, value) {
    return invokedCapitalized(ctx) ? capitalizeText(value) : String(value);
}

// ---------- registration ----------

export function registerPronounMacros(safeRegister = defaultRegister) {
    for (const subject of Object.values(SUBJECTS)) {
        const { prefix } = subject;

        for (const slot of PRONOUN_SLOTS) {
            const docs = SLOT_DOCS[slot];
            safeRegister(`${prefix}${slot}`, {
                category: CATEGORY_PRONOUN,
                description: docs[subject.key],
                returns: docs.returns,
                exampleUsage: [`{{${prefix}${slot}}}`, `{{${capitalizeText(prefix + slot)}}}`],
                handler: ctx => cased(ctx, resolveSet(subject, ctx)[slot]),
            });
        }

        safeRegister(`${prefix}pronouns`, {
            category: CATEGORY_PRONOUN,
            description: subject.setDescription,
            returns: uiText('the pronoun set, such as "she/her"'),
            exampleUsage: [`{{${prefix}pronouns}}`],
            handler: ctx => resolveSet(subject, ctx).short,
        });

        safeRegister(`${prefix}pverb`, {
            category: CATEGORY_PRONOUN,
            unnamedArgs: [
                { name: 'singular', description: 'The form that goes with he, she, it and neo-pronouns, such as "is".' },
                { name: 'plural', description: 'The form that goes with they, such as "are".' },
            ],
            description: subject.verbDescription,
            returns: uiText('whichever of the two forms agrees'),
            exampleUsage: [`{{${prefix}pverb::is::are}}`, `{{${prefix}pverb::has::have}}`],
            handler: (ctx) => {
                const [singular, plural] = ctx.unnamedArgs;
                return cased(ctx, resolveSet(subject, ctx).plural ? plural : singular);
            },
        });

        const setterName = `set${prefix}pronouns`;
        safeRegister(setterName, {
            category: CATEGORY_PRONOUN,
            unnamedArgs: [
                { name: 'pronouns', description: uiText('A set: she/her, he/him, they/them, it/its, or all five forms separated by "/". Leave it empty to go back to the saved setting.') },
            ],
            description: subject.overrideDescription,
            returns: uiText('nothing'),
            exampleUsage: [`{{${setterName}::she/her}}`, `{{${setterName}::xe/xem/xyr/xyrs/xemself}}`],
            handler: (ctx) => {
                const spec = String(ctx.unnamedArgs[0] ?? '').trim();
                if (spec && !parsePronounSet(spec)) {
                    ctx.warn(`{{${setterName}}}: "${spec}" is not a pronoun set. Use ${PRESET_HINT}. Nothing changed.`);
                    return '';
                }
                const { state, mode } = resolveMacroState(ctx.env, { write: true });
                const map = overrides(state);
                if (!map) {
                    ctx.warn(`{{${setterName}}}: no chat is loaded, so there is nowhere to store it.`);
                    return '';
                }
                const changed = String(map[subject.key] ?? '') !== spec;
                map[subject.key] = spec;
                if (mode === 'live') {
                    touchChatState('pronouns');
                    if (changed) {
                        notifyPronounsChanged(subject.key, 'macro');
                    }
                }
                return '';
            },
        });
    }
}
