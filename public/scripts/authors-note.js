import {
    MAX_INJECTION_DEPTH,
    animation_duration,
    chat_metadata,
    eventSource,
    event_types,
    extension_prompt_roles,
    extension_prompt_types,
    getThumbnailUrlForViewport,
    saveSettingsDebounced,
    this_chid,
} from '../script.js';
import { getGroupMembers, getSelectedGroupSpeakerAvatar, groups, selected_group } from './group-chats.js';
import { extension_settings, getContext, saveMetadataDebounced } from './extensions.js';
import { getCharaFilename, debounce, cancelDebounce, delay, uuidv4 } from './utils.js';
import { POPUP_RESULT, Popup } from './popup.js';
import {
    DEFAULT_NOTE_PROFILE_ID,
    composeAuthorsNote,
    ensurePersonaNoteLibrary,
    getActiveNoteProfileId,
    getActiveNoteProfileIds,
    getNoteProfiles,
    getPersonaNoteEntry,
    isValidNotePosition,
    resolveActiveNoteProfiles,
} from './authors-note-profiles.js';
import { groupContextMembers } from './group-member-context.js';
import { getTokenCountAsync } from './tokenizers.js';
import { debounce_timeout } from './constants.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from './slash-commands/SlashCommandArgument.js';
export { MODULE_NAME as NOTE_MODULE_NAME };
import { t } from './i18n.js';
import { macros, MacroCategory } from './macros/macro-system.js';
import { MacrosParser } from './macros.js';
import { power_user } from './power-user.js';
import { setImageSource } from './loaded-images.js';

const MODULE_NAME = '2_floating_prompt'; // <= Deliberate, for sorting lower than memory

export var shouldWIAddPrompt = false;

export const metadata_keys = {
    prompt: 'note_prompt',
    interval: 'note_interval',
    depth: 'note_depth',
    position: 'note_position',
    role: 'note_role',
    chara: 'note_chara',
};

const chara_note_position = {
    replace: 0,
    before: 1,
    after: 2,
};

const DEFAULT_DEPTH = 4;
const DEFAULT_POSITION = 1;
const DEFAULT_INTERVAL = 1;
// script.js and this module import each other, so extension_prompt_roles is still in its temporal
// dead zone while this module body runs. The default role has to be read lazily, at call time.
const getDefaultRole = () => extension_prompt_roles.SYSTEM;

// An attribute selector on the whole document scans every element of a long chat,
// so keep panel refreshes scoped to the panel itself.
const findInNotePanel = selector => $('#floatingPrompt').find(selector);

// Neconyan: resolving these at read time keeps a chat that never used an Author's Note out of
// chat_metadata. Stamping the defaults in on load dirtied every chat the moment it was opened, and
// there is no metadata-only write: saving chat metadata rewrites the entire chat file.
export function getAuthorsNotePrompt() {
    return chat_metadata[metadata_keys.prompt] ?? extension_settings.note?.default ?? '';
}

export function getAuthorsNoteInterval() {
    return chat_metadata[metadata_keys.interval] ?? extension_settings.note?.defaultInterval ?? DEFAULT_INTERVAL;
}

export function getAuthorsNotePosition() {
    return chat_metadata[metadata_keys.position] ?? extension_settings.note?.defaultPosition ?? DEFAULT_POSITION;
}

export function getAuthorsNoteDepth() {
    return chat_metadata[metadata_keys.depth] ?? extension_settings.note?.defaultDepth ?? DEFAULT_DEPTH;
}

export function getAuthorsNoteRole() {
    return chat_metadata[metadata_keys.role] ?? extension_settings.note?.defaultRole ?? getDefaultRole();
}

// Neconyan divergence: character and group Author's Notes use a fork-owned scoped store while preserving existing note settings.
function ensureCharacterNoteStore() {
    if (!extension_settings.note.chara) {
        extension_settings.note.chara = [];
    }

    return extension_settings.note.chara;
}

function getCharacterNoteKey(avatarId, groupId = '') {
    const avatarName = getCharaFilename(null, { manualAvatarKey: avatarId });
    if (!avatarName) {
        return null;
    }

    return groupId ? `group:${groupId}:${avatarName}` : `individual:${avatarName}`;
}

function getCharacterNoteByKey(noteKey) {
    if (!noteKey || !extension_settings.note.chara) {
        return null;
    }

    return extension_settings.note.chara.find((entry) => entry.name === noteKey) ?? null;
}

function getCharacterNoteByAvatar(avatarId, groupId = '') {
    const noteKey = getCharacterNoteKey(avatarId, groupId);
    const scopedNote = getCharacterNoteByKey(noteKey);
    if (scopedNote || groupId) {
        return scopedNote;
    }

    const legacyName = getCharaFilename(null, { manualAvatarKey: avatarId });
    return getCharacterNoteByKey(legacyName);
}

function getPersonaAvatar() {
    return getContext().userAvatar || '';
}

function normalizeNoteProfile(profile) {
    const position = Number(profile?.position);
    return {
        id: String(profile?.id || DEFAULT_NOTE_PROFILE_ID),
        name: String(profile?.name ?? '').trim() || t`Default`,
        prompt: String(profile?.prompt ?? ''),
        position: isValidNotePosition(position) ? position : chara_note_position.replace,
    };
}

function getPlainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function inProfileOrder(profiles, ids) {
    const wanted = new Set(Array.isArray(ids) ? ids : []);
    return profiles.filter(profile => wanted.has(profile.id)).map(profile => profile.id);
}

/**
 * Profile fields for a character or persona note, with notes saved before profiles existed read as
 * one Default profile. Character notes (`perPersona`) can use several profiles at once: the shared
 * mix in `activeProfiles`, or a separate collection and mix in `personaNoteLibraries`. Legacy
 * `personaProfiles` and `personaActiveProfiles` selections identify legacy persona-owned notes.
 */
function normalizeNoteProfiles(entry, { perPersona = false } = {}) {
    const profiles = getNoteProfiles(entry ?? {}).map(normalizeNoteProfile);
    const ids = new Set(profiles.map(profile => profile.id));
    const state = {
        profiles,
        activeProfile: ids.has(entry?.activeProfile) ? entry.activeProfile : profiles[0].id,
    };

    if (perPersona) {
        const personaProfiles = Object.entries(getPlainObject(entry?.personaProfiles))
            .filter(([avatar, id]) => avatar && ids.has(id));
        const personaMixes = Object.entries(getPlainObject(entry?.personaActiveProfiles))
            .filter(([avatar, list]) => avatar && Array.isArray(list));
        state.perPersona = Boolean(entry?.perPersona);
        state.activeProfiles = Array.isArray(entry?.activeProfiles)
            ? inProfileOrder(profiles, entry.activeProfiles)
            : [state.activeProfile];
        state.personaProfiles = Object.fromEntries(personaProfiles);
        state.personaActiveProfiles = {
            ...Object.fromEntries(personaProfiles.map(([avatar, id]) => [avatar, [id]])),
            ...Object.fromEntries(personaMixes.map(([avatar, list]) => [avatar, inProfileOrder(profiles, list)])),
        };
        state.personaNoteLibraries = Object.fromEntries(Object.entries(getPlainObject(entry?.personaNoteLibraries))
            .filter(([avatar, library]) => avatar && library && Array.isArray(library.profiles)
                && library.profiles.some(profile => profile && typeof profile.id === 'string' && profile.id))
            .map(([avatar, library]) => {
                const normalized = normalizeNoteProfiles(library);
                return [avatar, { ...library, ...normalized, activeProfiles: Array.isArray(library.activeProfiles)
                    ? inProfileOrder(normalized.profiles, library.activeProfiles) : [normalized.activeProfile] }];
            }));
    }

    return state;
}

function ensureNoteProfiles(entry, options) {
    return Object.assign(entry, normalizeNoteProfiles(entry, options));
}

// The character note profile open in the editor. It is separate from the mix in use, so a note can
// be edited without switching it on or off.
let editingCharaProfileId = '';

function getEditingProfile(slotName, state, activeProfiles) {
    if (slotName === 'chara') {
        return state.profiles.find(profile => profile.id === editingCharaProfileId) ?? activeProfiles[0] ?? state.profiles[0];
    }

    return activeProfiles[0] ?? state.profiles[0];
}

/**
 * What a note slot shows: `active` lists the profiles in use (several for a character note, one for
 * a persona note) and `profile` is the one open in the editor.
 */
function getNoteView(slotName, entry) {
    const state = normalizeNoteProfiles(entry, { perPersona: noteSlots[slotName].perPersona });
    const persona = getPersonaAvatar();
    const merged = { ...entry, ...state };
    const active = noteSlots[slotName].perPersona
        ? resolveActiveNoteProfiles(merged, persona)
        : state.profiles.filter(profile => profile.id === getActiveNoteProfileId(merged, persona));
    const view = { ...state, profiles: getNoteProfiles(merged, persona) };
    return { ...view, active, profile: getEditingProfile(slotName, view, active) };
}

function getMixedNoteProfileIds(note) {
    return getActiveNoteProfileIds(note, getPersonaAvatar());
}

function setMixedNoteProfileIds(note, ids) {
    note.activeProfiles = inProfileOrder(note.profiles, ids);
}

// The top-level prompt and position, `activeProfile` and `personaProfiles` mirror the first note in
// use, for readers that predate profiles or mixing.
function syncNoteMirror(entry) {
    const persona = getPersonaAvatar();
    if (Array.isArray(entry.activeProfiles)) {
        entry.activeProfile = entry.activeProfiles[0] ?? entry.activeProfile;
        entry.personaProfiles = Object.fromEntries(Object.entries(entry.personaActiveProfiles ?? {})
            .filter(([, list]) => list.length)
            .map(([avatar, list]) => [avatar, list[0]]));
        const [first] = resolveActiveNoteProfiles(entry, persona);
        entry.prompt = first?.prompt ?? '';
        entry.position = first?.position ?? chara_note_position.replace;
        return;
    }

    const activeId = getActiveNoteProfileId(entry, persona);
    const profile = entry.profiles.find(item => item.id === activeId) ?? entry.profiles[0];
    entry.prompt = profile.prompt;
    entry.position = profile.position;
}

function normalizeCharacterNote(note, noteKey = '') {
    if (!note || typeof note !== 'object') {
        return null;
    }

    const normalized = {
        name: noteKey || note.name || '',
        useChara: Boolean(note.useChara),
        ...normalizeNoteProfiles(note, { perPersona: true }),
    };
    syncNoteMirror(normalized);
    return normalized;
}

function getLegacyGroupCharacterNote(groupId) {
    if (!groupId) {
        return null;
    }

    const avatars = [
        getSelectedGroupSpeakerAvatar(),
        ...getGroupMembers(groupId).map(character => character?.avatar),
    ].filter(Boolean);

    const groupNotes = avatars
        .map(avatarId => getCharacterNoteByAvatar(avatarId, groupId))
        .filter(note => note?.prompt || note?.useChara);

    return groupNotes[0] ?? null;
}

function getGroupChatCharacterNote({ migrate = false } = {}) {
    const context = getContext();
    if (!context.groupId) {
        return null;
    }

    const metadataNote = normalizeCharacterNote(chat_metadata[metadata_keys.chara], `group:${context.groupId}`);
    if (metadataNote) {
        chat_metadata[metadata_keys.chara] = metadataNote;
        return metadataNote;
    }

    const legacyNote = normalizeCharacterNote(getLegacyGroupCharacterNote(context.groupId), `group:${context.groupId}`);
    if (legacyNote && migrate) {
        chat_metadata[metadata_keys.chara] = legacyNote;
        saveMetadataDebounced();
    }

    return legacyNote;
}

function getEditableCharacterNoteAvatar() {
    const context = getContext();
    return context.characterId !== undefined ? context.characters[context.characterId]?.avatar || '' : '';
}

function getEditableCharacterNoteName() {
    const context = getContext();
    if (context.groupId) {
        return `group:${context.groupId}`;
    }

    const avatarId = getEditableCharacterNoteAvatar();
    return avatarId ? getCharacterNoteKey(avatarId) : null;
}

function getEditableCharacterNote(options = {}) {
    const context = getContext();
    if (context.groupId) {
        return getGroupChatCharacterNote(options);
    }

    const note = getCharacterNoteByKey(getEditableCharacterNoteName());
    if (note) {
        return note;
    }

    const avatarId = getEditableCharacterNoteAvatar();
    return avatarId ? getCharacterNoteByAvatar(avatarId) : null;
}

function getActiveGroupCharacterNote(context) {
    if (!context.groupId) {
        return null;
    }

    return getGroupChatCharacterNote({ migrate: true });
}

// Each present, unmuted member's own Character Author's Note from their solo chats.
function getGroupMemberCharacterNotes(context) {
    const group = context.groupId ? groups.find(item => item.id == context.groupId) : null;
    if (!group) {
        return [];
    }

    const speaker = context.characterId !== undefined ? context.characters[context.characterId]?.avatar : '';
    return groupContextMembers(chat_metadata, group, [speaker])
        .map(avatar => getCharacterNoteByAvatar(avatar))
        .filter(Boolean);
}

function getWritableCharacterNote() {
    const context = getContext();
    const noteKey = getEditableCharacterNoteName();
    if (!noteKey) {
        return null;
    }

    if (context.groupId) {
        const groupNote = getGroupChatCharacterNote() ?? normalizeCharacterNote({ useChara: false }, noteKey);
        chat_metadata[metadata_keys.chara] = groupNote;
        return groupNote;
    }

    let note = getEditableCharacterNote();
    if (!note) {
        note = { name: noteKey, prompt: '', useChara: false, position: chara_note_position.replace };
        ensureCharacterNoteStore().push(note);
    } else if (note.name !== noteKey) {
        // Notes saved under the bare file name move to the individual key on their first edit.
        note.name = noteKey;
    }

    return ensureNoteProfiles(note, { perPersona: true });
}

function isUnusedNote(note, enabledKey) {
    return !note[enabledKey] && !note.perPersona && !Object.keys(note.personaNoteLibraries ?? {}).length
        && note.profiles.length === 1 && !note.profiles[0].prompt;
}

function commitCharacterNote(note, { deferRender = false } = {}) {
    syncNoteMirror(note);

    if (getContext().groupId) {
        chat_metadata[metadata_keys.chara] = note;
        saveMetadataDebounced();
        updateSettings({ saveExtensionSettings: false, deferRender });
        return;
    }

    const store = ensureCharacterNoteStore();
    const index = store.indexOf(note);
    if (index >= 0 && isUnusedNote(note, 'useChara')) {
        store.splice(index, 1);
    }

    updateSettings({ deferRender });
}

function ensurePersonaNoteStore() {
    const store = extension_settings.note.persona;
    if (!store || typeof store !== 'object' || Array.isArray(store)) {
        extension_settings.note.persona = {};
    }

    return extension_settings.note.persona;
}

function getPersonaNote() {
    return getPersonaNoteEntry(extension_settings.note?.persona, getPersonaAvatar());
}

function getWritablePersonaNote() {
    const avatar = getPersonaAvatar();
    if (!avatar) {
        return null;
    }

    const store = ensurePersonaNoteStore();
    if (!getPersonaNoteEntry(store, avatar)) {
        store[avatar] = { useNote: false, prompt: '', position: chara_note_position.replace };
    }

    return ensureNoteProfiles(store[avatar]);
}

function commitPersonaNote(note, { deferRender = false } = {}) {
    syncNoteMirror(note);

    const store = ensurePersonaNoteStore();
    const avatar = getPersonaAvatar();
    if (avatar && store[avatar] === note && isUnusedNote(note, 'useNote')) {
        delete store[avatar];
    }

    updateSettings({ deferRender });
}

/**
 * The character and persona note panels share their profile controls; these describe what differs.
 */
const noteSlots = {
    chara: {
        enabledKey: 'useChara',
        checkbox: '#extension_use_floating_chara',
        radioName: 'extension_floating_char_position',
        perPersona: true,
        getReadable: () => getEditableCharacterNote({ migrate: true }),
        getWritable: getWritableCharacterNote,
        commit: commitCharacterNote,
        canEdit: () => Boolean(getContext().groupId || getEditableCharacterNoteAvatar()),
        setTokenCounter: value => setCharaPromptTokenCounterDebounced(value),
    },
    persona: {
        enabledKey: 'useNote',
        checkbox: '#extension_use_floating_persona',
        radioName: 'extension_floating_persona_position',
        perPersona: false,
        getReadable: getPersonaNote,
        getWritable: getWritablePersonaNote,
        commit: commitPersonaNote,
        canEdit: () => Boolean(getPersonaAvatar()),
        setTokenCounter: value => setPersonaPromptTokenCounterDebounced(value),
    },
};

function getNoteParts(slotName, entry) {
    if (!entry?.[noteSlots[slotName].enabledKey]) {
        return [];
    }

    return getNoteView(slotName, entry).active.map(profile => ({ enabled: true, prompt: profile.prompt, position: profile.position }));
}

function getActiveNotePrompt(slotName) {
    const entry = noteSlots[slotName].getReadable();
    return entry ? getNoteView(slotName, entry).active.map(profile => profile.prompt).filter(Boolean).join('\n') : '';
}

function getEditingNotePrompt(slotName) {
    const entry = noteSlots[slotName].getReadable();
    return entry ? getNoteView(slotName, entry).profile.prompt : '';
}

function editNote(slotName, mutate, options) {
    const slot = noteSlots[slotName];
    const note = slot.getWritable();
    if (!note) {
        console.warn(`Author's Note: no ${slotName} is selected to save this note for.`);
        toastr.error(slotName === 'persona'
            ? t`Select a persona before editing the persona author's note.`
            : t`Select a character before editing the character's author's note.`);
        return false;
    }

    const editingId = getNoteView(slotName, note).profile.id;
    const library = slotName === 'chara' ? ensurePersonaNoteLibrary(note, getPersonaAvatar()) : note;
    mutate(library, library.profiles.find(profile => profile.id === editingId) ?? library.profiles[0], note);
    if (Array.isArray(library.activeProfiles)) {
        library.activeProfile = library.activeProfiles[0] ?? library.activeProfile;
    }
    slot.commit(note, options);
    return true;
}

function selectNoteProfile(note, profileId) {
    const persona = getPersonaAvatar();
    if (note.perPersona && persona) {
        note.personaProfiles[persona] = profileId;
    } else {
        note.activeProfile = profileId;
    }
}

function refreshNoteTokenCounter(slotName) {
    noteSlots[slotName].setTokenCounter(getEditingNotePrompt(slotName));
}

function onNotePromptInput(slotName, value) {
    noteSlots[slotName].setTokenCounter(value);
    editNote(slotName, (_note, profile) => {
        profile.prompt = value;
    }, { deferRender: true });
}

function onNoteEnabledChanged(slotName, value) {
    editNote(slotName, (_library, _profile, note) => {
        note[noteSlots[slotName].enabledKey] = value;
    });
}

function onNotePositionChanged(slotName, value) {
    editNote(slotName, (_note, profile) => {
        profile.position = Number(value);
    });
}

function onNoteProfileSelected(slotName, profileId) {
    editNote(slotName, (note) => {
        if (note.profiles.some(profile => profile.id === profileId)) {
            selectNoteProfile(note, profileId);
        }
    });
    refreshNoteTokenCounter(slotName);
}

function onCharaNoteMixChanged(profileId, used) {
    editNote('chara', (note) => {
        const mixed = getMixedNoteProfileIds(note).filter(id => id !== profileId);
        setMixedNoteProfileIds(note, used ? [...mixed, profileId] : mixed);
    });
}

function onCharaNoteOpened(profileId) {
    editingCharaProfileId = profileId;
    renderNoteSlot('chara');
    refreshNoteTokenCounter('chara');
}

function onCharaPerPersonaChanged(value) {
    const note = getWritableCharacterNote();
    if (!note) return;
    const adoptShared = !note.perPersona && value;
    if (note.perPersona && !value) {
        const avatars = new Set([getPersonaAvatar(), ...Object.keys(note.personaProfiles), ...Object.keys(note.personaActiveProfiles), ...Object.keys(note.personaNoteLibraries)]);
        for (const avatar of avatars) ensurePersonaNoteLibrary(note, avatar);
    }
    note.perPersona = value;
    if (value) ensurePersonaNoteLibrary(note, getPersonaAvatar(), { adoptShared });
    editingCharaProfileId = '';
    commitCharacterNote(note);
}

// A persona or chat can change while a naming/confirmation dialog is open. Never apply its
// result to the newly selected collection or to a different note in the editor.
function guardNoteEdit(slotName) {
    const avatar = getPersonaAvatar();
    const target = getEditableCharacterNoteName();
    const metadata = chat_metadata;
    const entry = noteSlots[slotName].getReadable();
    const perPersona = Boolean(entry?.perPersona);
    const profileId = getNoteView(slotName, entry).profile.id;
    return () => avatar === getPersonaAvatar() && target === getEditableCharacterNoteName()
        && metadata === chat_metadata && perPersona === Boolean(noteSlots[slotName].getReadable()?.perPersona)
        && profileId === getNoteView(slotName, noteSlots[slotName].getReadable()).profile.id;
}

async function onNewNoteProfile(slotName) {
    const slot = noteSlots[slotName];
    if (!slot.canEdit()) {
        return;
    }

    const isCurrent = guardNoteEdit(slotName);
    const current = getNoteView(slotName, slot.getReadable());
    const name = slotName === 'chara'
        ? await Popup.show.input(t`New note`, t`Name the new note. It starts empty and is switched on for this mix.`, '')
        : await Popup.show.input(
            t`Save as a new profile`,
            t`Name the new profile. It starts as a copy of the one on screen.`,
            t`${current.profile.name} copy`,
        );
    if (!String(name ?? '').trim() || !isCurrent()) {
        return;
    }

    editNote(slotName, (note, profile) => {
        if (slotName === 'chara') {
            const created = { id: uuidv4(), name: String(name).trim(), prompt: '', position: chara_note_position.after };
            note.profiles.push(created);
            setMixedNoteProfileIds(note, [...getMixedNoteProfileIds(note), created.id]);
            editingCharaProfileId = created.id;
            return;
        }

        const created = { id: uuidv4(), name: String(name).trim(), prompt: profile.prompt, position: profile.position };
        note.profiles.push(created);
        selectNoteProfile(note, created.id);
    });
    refreshNoteTokenCounter(slotName);
    if (slotName === 'chara') {
        findInNotePanel('#extension_floating_chara').trigger('focus');
    }
}

async function onRenameNoteProfile(slotName) {
    const slot = noteSlots[slotName];
    if (!slot.canEdit()) {
        return;
    }

    const isCurrent = guardNoteEdit(slotName);
    const current = getNoteView(slotName, slot.getReadable());
    const name = slotName === 'chara'
        ? await Popup.show.input(t`Rename note`, t`Enter a new name for this note.`, current.profile.name)
        : await Popup.show.input(t`Rename profile`, t`Enter a new name for this profile.`, current.profile.name);
    if (!String(name ?? '').trim() || !isCurrent()) {
        return;
    }

    editNote(slotName, (_note, profile) => {
        profile.name = String(name).trim();
    });
}

async function onDeleteNoteProfile(slotName) {
    const slot = noteSlots[slotName];
    if (!slot.canEdit()) {
        return;
    }

    const isCurrent = guardNoteEdit(slotName);
    const isCharaNote = slotName === 'chara';
    const current = getNoteView(slotName, slot.getReadable());
    if (current.profiles.length <= 1) {
        toastr.info(isCharaNote
            ? t`This is the only note. Clear its text instead if you no longer need it.`
            : t`This is the only profile. Clear its text instead if you no longer need it.`);
        return;
    }

    // Escaped inline: tests/authors-note-input.test.js runs this file in a sandbox without utils.js.
    const safeName = String(current.profile.name ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const confirmed = isCharaNote
        ? await Popup.show.confirm(t`Delete note`, t`Delete the note "${safeName}"? This cannot be undone.`)
        : await Popup.show.confirm(t`Delete profile`, t`Delete the profile "${safeName}"? This cannot be undone.`);
    if (confirmed !== POPUP_RESULT.AFFIRMATIVE || !isCurrent()) {
        return;
    }

    editNote(slotName, (note, profile) => {
        note.profiles = note.profiles.filter(item => item.id !== profile.id);
        if (note.activeProfile === profile.id) {
            note.activeProfile = note.profiles[0].id;
        }
        for (const [avatar, id] of Object.entries(note.personaProfiles ?? {})) {
            if (id === profile.id) {
                delete note.personaProfiles[avatar];
            }
        }
        if (Array.isArray(note.activeProfiles)) {
            note.activeProfiles = note.activeProfiles.filter(id => id !== profile.id);
        }
        for (const [avatar, list] of Object.entries(note.personaActiveProfiles ?? {})) {
            note.personaActiveProfiles[avatar] = list.filter(id => id !== profile.id);
        }
    });
    refreshNoteTokenCounter(slotName);
}

const NOTE_POSITION_LABELS = {
    [chara_note_position.before]: () => t`Top`,
    [chara_note_position.replace]: () => t`Replaces`,
    [chara_note_position.after]: () => t`Bottom`,
};

/**
 * One row per character note: a tick puts it in the mix, the name opens it in the editor. Rows are
 * reused by note id so focus stays put while the list re-renders after each change.
 */
function renderCharaNoteList(view, canEdit) {
    const list = findInNotePanel('#extension_floating_chara_notes').get(0);
    if (!list) {
        return;
    }

    const activeIds = new Set(view.active.map(profile => profile.id));
    const existing = new Map([...list.children].map(row => [row.dataset.anNoteId, row]));
    const rows = view.profiles.map((profile) => {
        let row = existing.get(profile.id);
        if (!row) {
            row = document.createElement('li');
            row.className = 'an-note-row';
            row.dataset.anNoteId = profile.id;
            row.innerHTML = `
                <label class="an-note-check">
                    <input type="checkbox" class="an-note-toggle" />
                </label>
                <button type="button" class="an-note-open">
                    <span class="an-note-name"></span>
                    <small class="an-note-meta"></small>
                </button>`;
        }

        const used = activeIds.has(profile.id);
        const editing = profile.id === view.profile.id;
        const meta = [NOTE_POSITION_LABELS[profile.position]?.() ?? '', profile.prompt.trim() ? '' : t`Empty`].filter(Boolean).join(' · ');
        row.classList.toggle('is-used', used);
        row.classList.toggle('is-editing', editing);
        const toggle = row.querySelector('.an-note-toggle');
        toggle.checked = used;
        toggle.disabled = !canEdit;
        toggle.setAttribute('aria-label', t`Use ${profile.name}`);
        const open = row.querySelector('.an-note-open');
        open.disabled = !canEdit;
        open.setAttribute('aria-pressed', String(editing));
        open.title = t`Edit ${profile.name}`;
        row.querySelector('.an-note-name').textContent = profile.name;
        row.querySelector('.an-note-meta').textContent = meta;
        return row;
    });

    rows.forEach((row, index) => {
        if (list.children[index] !== row) {
            list.insertBefore(row, list.children[index] ?? null);
        }
    });
    while (list.children.length > rows.length) {
        list.lastElementChild.remove();
    }
}

function renderNoteSlot(slotName) {
    const slot = noteSlots[slotName];
    const canEdit = slot.canEdit();
    const entry = canEdit ? slot.getReadable() : null;
    const view = getNoteView(slotName, entry);

    if (slotName === 'chara') {
        renderCharaNoteList(view, canEdit);
        findInNotePanel('#extension_floating_chara_editing').text(view.profile.name);
    } else {
        const $select = $(`#extension_floating_${slotName}_profile`);
        const optionsChanged = $select.children('option').length !== view.profiles.length
            || view.profiles.some((profile, index) => {
                const option = $select.children('option').get(index);
                return option?.value !== profile.id || option?.textContent !== profile.name;
            });

        if (optionsChanged) {
            $select.empty();
            for (const profile of view.profiles) {
                $select.append(new Option(profile.name, profile.id));
            }
        }

        $select.val(view.profile.id);
    }

    $(`#extension_floating_${slotName}`).val(canEdit ? view.profile.prompt : '');
    $(slot.checkbox).prop('checked', Boolean(entry?.[slot.enabledKey]));
    findInNotePanel(`input[name="${slot.radioName}"][value="${view.profile.position}"]`).prop('checked', true);
    if (slot.perPersona) {
        $('#extension_floating_chara_per_persona').prop('checked', Boolean(canEdit && view.perPersona));
    }
}

function setNoteSlotDisabled(slotName) {
    const slot = noteSlots[slotName];
    const disabled = !slot.canEdit();
    findInNotePanel(`#extension_floating_${slotName}, #extension_floating_${slotName}_profile, ${slot.checkbox}, input[name="${slot.radioName}"]`).prop('disabled', disabled);
    findInNotePanel(`[data-an-profile-slot="${slotName}"]`).toggleClass('disabled', disabled).attr('aria-disabled', String(disabled));
    if (slot.perPersona) {
        $('#extension_floating_chara_per_persona').prop('disabled', disabled);
        findInNotePanel('#extension_floating_chara_notes').find('.an-note-toggle, .an-note-open').prop('disabled', disabled);
    }
}

function onPersonaDeleted({ avatarId } = {}) {
    if (!avatarId) {
        return;
    }

    let changed = false;
    const personaStore = extension_settings.note.persona;
    if (getPersonaNoteEntry(personaStore, avatarId)) {
        delete personaStore[avatarId];
        changed = true;
    }
    const groupNote = getContext().groupId ? chat_metadata[metadata_keys.chara] : null;
    let metadataChanged = false;
    for (const note of [...(extension_settings.note.chara ?? []), groupNote]) {
        for (const key of ['personaProfiles', 'personaActiveProfiles', 'personaNoteLibraries']) {
            if (note?.[key] && Object.hasOwn(note[key], avatarId)) {
                delete note[key][avatarId];
                if (note === groupNote) metadataChanged = true;
                else changed = true;
            }
        }
    }
    if (changed) {
        saveSettingsDebounced();
    }
    if (metadataChanged) saveMetadataDebounced();
}

function renderPersonaNoteLabel() {
    const avatar = getPersonaAvatar();
    const name = avatar ? power_user.personas?.[avatar] || avatar : '';
    $('#extension_floating_persona_name').text(name ? t`Saved for ${name}.` : t`Select a persona to use this note.`);
}

const VALID_AN_TABS = new Set(['chat', 'character', 'persona', 'defaults']);

export function setAuthorsNoteTab(tabName) {
    const target = VALID_AN_TABS.has(tabName) ? tabName : 'chat';
    findInNotePanel('[data-an-tab]').each(function () {
        const active = $(this).attr('data-an-tab') === target;
        $(this).toggleClass('is-active', active).attr('aria-selected', String(active));
    });
    findInNotePanel('[data-an-panel]').each(function () {
        const active = $(this).attr('data-an-panel') === target;
        $(this).toggleClass('is-active', active).prop('hidden', !active);
    });
}

function renderNoteTargetsAndSummary() {
    renderPersonaNoteLabel();

    const context = getContext();
    const personaAvatar = getPersonaAvatar();
    const personaName = personaAvatar ? power_user.personas?.[personaAvatar] || personaAvatar : '';
    const personaThumb = personaAvatar ? getThumbnailUrlForViewport('persona', personaAvatar) : '';

    $('#an_persona_title').text(personaName || t`Persona Author's Note (Private)`);
    setImageSource($('#an_persona_avatar').attr('alt', personaName).prop('hidden', !personaThumb)[0], personaThumb);

    const charAvatar = getEditableCharacterNoteAvatar();
    const groupRecord = context.groupId ? groups.find(item => item.id === context.groupId) : null;
    const charName = groupRecord?.name
        || (context.characterId !== undefined ? context.characters?.[context.characterId]?.name : '')
        || '';
    const charThumb = !context.groupId && charAvatar ? getThumbnailUrlForViewport('avatar', charAvatar) : '';
    $('#an_chara_name').text(charName || t`Character Author's Note (Private)`);
    setImageSource($('#an_chara_avatar').attr('alt', charName).prop('hidden', !charThumb)[0], charThumb);

    const perPersonaHint = personaName
        ? t`Saved notes and ticked selection for ${personaName}. Other personas keep their own notes. Turn this off to return to the shared notes.`
        : t`Each persona keeps its own saved notes and ticked selection for this character. Turn this off to return to the shared notes.`;
    $('#an_chara_per_persona_hint').text(perPersonaHint);

    const hasChat = Boolean(context.groupId || charAvatar);
    const interval = getAuthorsNoteInterval();
    const chatPrompt = hasChat ? String(getAuthorsNotePrompt() ?? '').trim() : '';
    const chatActive = hasChat && interval > 0 && Boolean(chatPrompt);

    const charaEntry = hasChat ? noteSlots.chara.getReadable() : null;
    const charaView = getNoteView('chara', charaEntry);
    const charaInUse = charaView.active.filter(profile => String(profile.prompt ?? '').trim());
    const charaActive = Boolean(hasChat && charaEntry?.useChara && charaInUse.length);

    const personaEntry = noteSlots.persona.getReadable();
    const personaView = getNoteView('persona', personaEntry);
    const personaActive = Boolean(personaAvatar && personaEntry?.useNote && String(personaView.profile.prompt ?? '').trim());

    const defaultsActive = Boolean(String(extension_settings.note?.default ?? '').trim());

    findInNotePanel('[data-an-tab="chat"]').toggleClass('has-note', chatActive);
    findInNotePanel('[data-an-tab="character"]').toggleClass('has-note', charaActive);
    findInNotePanel('[data-an-tab="persona"]').toggleClass('has-note', personaActive);
    findInNotePanel('[data-an-tab="defaults"]').toggleClass('has-note', defaultsActive);

    const statusBadge = !hasChat
        ? t`No chat open`
        : interval <= 0
            ? t`Disabled`
            : interval === 1
                ? t`Every message`
                : t`Every ${interval} messages`;
    $('#an_chat_status_badge').text(statusBadge).toggleClass('is-muted', !hasChat || interval <= 0);

    const personaStatus = !personaAvatar
        ? t`Select a persona to use this note.`
        : personaEntry?.useNote
            ? (String(personaView.profile.prompt ?? '').trim()
                ? t`Active (${personaView.profile.name})`
                : t`Enabled (${personaView.profile.name}, empty)`)
            : (String(personaView.profile.prompt ?? '').trim()
                ? t`Saved (${personaView.profile.name}, off)`
                : t`Follows your persona across chats`);
    $('#persona_author_note_status').text(personaStatus);
    const personaButtonActive = Boolean(personaEntry?.useNote && String(personaView.profile.prompt ?? '').trim());
    $('#persona_author_note_button').toggleClass('has-note', personaButtonActive).attr('aria-pressed', String(personaButtonActive));

    const activeSources = [];
    const replaced = (charaActive && charaInUse.some(profile => Number(profile.position) === chara_note_position.replace))
        || (personaActive && Number(personaView.profile.position) === chara_note_position.replace);
    if (chatActive && !replaced) {
        activeSources.push(t`This chat`);
    }
    if (charaActive) {
        activeSources.push(`${charName || t`Character`} (${charaInUse.map(profile => profile.name).join(', ')})`);
    }
    if (personaActive) {
        activeSources.push(`${personaName || t`Persona`} (${personaView.profile.name})`);
    }

    // Every caption the summary can show is built with t; the character, persona and note names inside it are data.
    const $summary = $('#an_in_use').attr('data-i18n-ignore', '');
    if (!hasChat) {
        $summary.text(personaActive
            ? t`Persona note (${personaView.profile.name}) is ready and will apply once you open a chat.`
            : t`Open a chat to edit its note, or set a Persona or New chats note here.`);
        $summary.toggleClass('is-active', personaActive);
    } else if (interval <= 0) {
        $summary.text(t`Insertion frequency is 0, so no Author's Note is sent in this chat.`);
        $summary.removeClass('is-active');
    } else if (activeSources.length) {
        $summary.text(t`Active in this chat: ${activeSources.join(' + ')}`);
        $summary.addClass('is-active');
    } else {
        $summary.text(t`No Author's Note text is active for this chat yet.`);
        $summary.removeClass('is-active');
    }
}

function setNoteTextCommand(_, text) {
    if (text) {
        $('#extension_floating_prompt').val(text).trigger('input');
        toastr.success(t`Author's Note text updated`);
    }
    return getAuthorsNotePrompt();
}

function setNoteDepthCommand(_, text) {
    if (text) {
        const value = Number(text);

        if (Number.isNaN(value)) {
            toastr.error(t`Please enter a number.`);
            return;
        }

        $('#extension_floating_depth').val(Math.abs(value)).trigger('input');
        toastr.success(t`Author's Note depth updated`);
    }
    return getAuthorsNoteDepth();
}

function setNoteIntervalCommand(_, text) {
    if (text) {
        const value = Number(text);

        if (Number.isNaN(value)) {
            toastr.error(t`Please enter a number.`);
            return;
        }

        $('#extension_floating_interval').val(Math.abs(value)).trigger('input');
        toastr.success(t`Author's Note frequency updated`);
    }
    return getAuthorsNoteInterval();
}

function setNotePositionCommand(_, text) {
    const validPositions = {
        'after': 0,
        'scenario': 0,
        'chat': 1,
        'before_scenario': 2,
        'before': 2,
    };

    if (text) {
        const position = validPositions[text?.trim()?.toLowerCase()];

        if (typeof position === 'undefined') {
            toastr.error(t`Please pick a position from the list.`);
            return;
        }

        findInNotePanel(`input[name="extension_floating_position"][value="${position}"]`).prop('checked', true).trigger('input');
        toastr.info(t`Author's Note position updated`);
    }
    return Object.keys(validPositions).find(key => validPositions[key] == getAuthorsNotePosition());
}

function setNoteRoleCommand(_, text) {
    const validRoles = {
        'system': 0,
        'user': 1,
        'assistant': 2,
    };

    if (text) {
        const role = validRoles[text?.trim()?.toLowerCase()];

        if (typeof role === 'undefined') {
            toastr.error(t`Please pick a role from the list.`);
            return;
        }

        $('#extension_floating_role').val(Math.abs(role)).trigger('input');
        toastr.info(t`Author's Note role updated`);
    }
    return Object.keys(validRoles).find(key => validRoles[key] == getAuthorsNoteRole());
}

// Only the display waits for a pause. Update note data and prompt composition, and schedule
// saving immediately, so switching profiles/chats or sending uses the latest text.
const loadSettingsDebounced = debounce(() => loadSettings(), debounce_timeout.standard);

function updateSettings({ saveExtensionSettings = true, deferRender = false } = {}) {
    if (saveExtensionSettings) {
        saveSettingsDebounced();
    }
    if (deferRender) {
        loadSettingsDebounced();
    } else {
        loadSettings();
    }
    setFloatingPrompt();
}

const setMainPromptTokenCounterDebounced = debounce(async (value) => $('#extension_floating_prompt_token_counter').text(await getTokenCountAsync(value)), debounce_timeout.short);
const setCharaPromptTokenCounterDebounced = debounce(async (value) => $('#extension_floating_chara_token_counter').text(await getTokenCountAsync(value)), debounce_timeout.short);
const setPersonaPromptTokenCounterDebounced = debounce(async (value) => $('#extension_floating_persona_token_counter').text(await getTokenCountAsync(value)), debounce_timeout.short);
const setDefaultPromptTokenCounterDebounced = debounce(async (value) => $('#extension_floating_default_token_counter').text(await getTokenCountAsync(value)), debounce_timeout.short);

async function onExtensionFloatingPromptInput() {
    chat_metadata[metadata_keys.prompt] = $(this).val();
    setMainPromptTokenCounterDebounced(chat_metadata[metadata_keys.prompt]);
    updateSettings({ deferRender: true });
    saveMetadataDebounced();
}

async function onExtensionFloatingIntervalInput() {
    chat_metadata[metadata_keys.interval] = Number($(this).val());
    updateSettings();
    saveMetadataDebounced();
}

async function onExtensionFloatingDepthInput() {
    let value = Number($(this).val());

    if (value < 0) {
        value = Math.abs(value);
        $(this).val(value);
    }

    chat_metadata[metadata_keys.depth] = value;
    updateSettings();
    saveMetadataDebounced();
}

async function onExtensionFloatingPositionInput(e) {
    chat_metadata[metadata_keys.position] = Number(e.target.value);
    updateSettings();
    saveMetadataDebounced();
}

async function onDefaultPositionInput(e) {
    extension_settings.note.defaultPosition = Number(e.target.value);
    saveSettingsDebounced();
}

async function onDefaultDepthInput() {
    let value = Number($(this).val());

    if (value < 0) {
        value = Math.abs(value);
        $(this).val(value);
    }

    extension_settings.note.defaultDepth = value;
    saveSettingsDebounced();
}

async function onDefaultIntervalInput() {
    extension_settings.note.defaultInterval = Number($(this).val());
    saveSettingsDebounced();
}

function onExtensionFloatingRoleInput(e) {
    chat_metadata[metadata_keys.role] = Number(e.target.value);
    updateSettings();
    saveMetadataDebounced();
}

function onExtensionDefaultRoleInput(e) {
    extension_settings.note.defaultRole = Number(e.target.value);
    saveSettingsDebounced();
}

function onExtensionFloatingDefaultInput() {
    extension_settings.note.default = $(this).val();
    setDefaultPromptTokenCounterDebounced(extension_settings.note.default);
    updateSettings({ deferRender: true });
}

function loadSettings() {
    cancelDebounce(loadSettingsDebounced);
    if (extension_settings.note.defaultPosition === undefined) {
        extension_settings.note.defaultPosition = DEFAULT_POSITION;
    }

    if (extension_settings.note.defaultDepth === undefined) {
        extension_settings.note.defaultDepth = DEFAULT_DEPTH;
    }

    if (extension_settings.note.defaultInterval === undefined) {
        extension_settings.note.defaultInterval = DEFAULT_INTERVAL;
    }

    if (extension_settings.note.defaultRole === undefined) {
        extension_settings.note.defaultRole = getDefaultRole();
    }

    const hasChat = Boolean(getContext().groupId || getEditableCharacterNoteAvatar());
    const chatPrompt = getAuthorsNotePrompt();
    $('#extension_floating_prompt').val(chatPrompt);
    $('#extension_floating_interval').val(getAuthorsNoteInterval());
    $('#extension_floating_allow_wi_scan').prop('checked', extension_settings.note.allowWIScan ?? false);
    $('#extension_floating_depth').val(getAuthorsNoteDepth());
    $('#extension_floating_role').val(getAuthorsNoteRole());
    findInNotePanel(`input[name="extension_floating_position"][value="${getAuthorsNotePosition()}"]`).prop('checked', true);
    findInNotePanel('#extension_floating_prompt, #extension_floating_interval, #extension_floating_depth, #extension_floating_role, input[name="extension_floating_position"]').prop('disabled', !hasChat);

    renderNoteSlot('chara');
    renderNoteSlot('persona');
    renderNoteTargetsAndSummary();

    $('#extension_floating_default').val(extension_settings.note.default);
    $('#extension_default_depth').val(extension_settings.note.defaultDepth);
    $('#extension_default_interval').val(extension_settings.note.defaultInterval);
    $('#extension_default_role').val(extension_settings.note.defaultRole);
    findInNotePanel(`input[name="extension_default_position"][value="${extension_settings.note.defaultPosition}"]`).prop('checked', true);
}

export function setFloatingPrompt() {
    const context = getContext();
    if (!context.groupId && context.characterId === undefined) {
        console.debug('setFloatingPrompt: Not in a chat. Skipping.');
        shouldWIAddPrompt = false;
        return;
    }

    // take the count of messages
    let lastMessageNumber = Array.isArray(context.chat) && context.chat.length ? context.chat.filter(m => m.is_user).length : 0;

    console.debug(`
    setFloatingPrompt entered
    ------
    lastMessageNumber = ${lastMessageNumber}
    metadata_keys.interval = ${getAuthorsNoteInterval()}
    metadata_keys.position = ${getAuthorsNotePosition()}
    metadata_keys.depth = ${getAuthorsNoteDepth()}
    metadata_keys.role = ${getAuthorsNoteRole()}
    ------
    `);

    // interval 1 should be inserted no matter what
    if (getAuthorsNoteInterval() === 1) {
        lastMessageNumber = 1;
    }

    if (lastMessageNumber <= 0 || getAuthorsNoteInterval() <= 0) {
        context.setExtensionPrompt(MODULE_NAME, '', extension_prompt_types.NONE, MAX_INJECTION_DEPTH);
        $('#extension_floating_counter').text('(disabled)');
        shouldWIAddPrompt = false;
        return;
    }

    const messagesTillInsertion = lastMessageNumber >= getAuthorsNoteInterval()
        ? (lastMessageNumber % getAuthorsNoteInterval())
        : (getAuthorsNoteInterval() - lastMessageNumber);
    const shouldAddPrompt = messagesTillInsertion == 0;
    shouldWIAddPrompt = shouldAddPrompt;

    let prompt = shouldAddPrompt ? getAuthorsNotePrompt() : '';
    if (shouldAddPrompt) {
        const charaNote = context.groupId ? getActiveGroupCharacterNote(context) : getEditableCharacterNote();
        const memberNotes = getGroupMemberCharacterNotes(context);
        prompt = composeAuthorsNote(prompt, [
            ...getNoteParts('chara', charaNote),
            ...memberNotes.flatMap(note => getNoteParts('chara', note)),
            ...getNoteParts('persona', getPersonaNote()),
        ]);
    }
    context.setExtensionPrompt(
        MODULE_NAME,
        String(prompt),
        getAuthorsNotePosition(),
        getAuthorsNoteDepth(),
        extension_settings.note.allowWIScan,
        getAuthorsNoteRole(),
    );
    $('#extension_floating_counter').text(shouldAddPrompt ? '0' : messagesTillInsertion);
}

export function openAuthorsNotePanel(tabName = '') {
    const hasChat = Boolean(selected_group || this_chid !== undefined);
    if (!hasChat && !tabName && !getPersonaAvatar()) {
        toastr.warning(t`Select a character before trying to use Author's Note`, '', { timeOut: 5000 });
        return false;
    }

    loadSettings();
    setNoteSlotDisabled('chara');
    setNoteSlotDisabled('persona');

    const initialTab = tabName || (hasChat ? '' : (getPersonaAvatar() ? 'persona' : 'defaults'));
    if (initialTab) {
        setAuthorsNoteTab(initialTab);
    }

    const $ANcontainer = $('#floatingPrompt');
    if ($ANcontainer.css('display') !== 'flex') {
        $ANcontainer.addClass('resizing');
        $ANcontainer.css('display', 'flex');
        $ANcontainer.css('opacity', 0.0);
        $ANcontainer.transition({
            opacity: 1.0,
            duration: animation_duration,
        }, async function () {
            await delay(50);
            $ANcontainer.removeClass('resizing');
        });

        //auto-open the main AN inline drawer
        if ($('#ANBlockToggle')
            .siblings('.inline-drawer-content')
            .css('display') !== 'block') {
            $ANcontainer.addClass('resizing');
            $('#ANBlockToggle').trigger('click');
        }
    }
    return true;
}

let returnFocusToChatTools = false;

function onANMenuItemClick(event) {
    if (!selected_group && this_chid === undefined) {
        toastr.warning(t`Select a character before trying to use Author's Note`, '', { timeOut: 5000 });
        return;
    }

    if ($('#floatingPrompt').css('display') !== 'flex') {
        openAuthorsNotePanel();
        returnFocusToChatTools = event.originalEvent?.detail === 0;
        if (returnFocusToChatTools) {
            findInNotePanel('[data-an-tab][aria-selected="true"]').get(0)?.focus();
        }
    } else {
        $('#ANClose').trigger('click');
    }
}

async function onChatChanged() {
    loadSettings();
    setFloatingPrompt();
    setNoteSlotDisabled('chara');
    setNoteSlotDisabled('persona');

    const authorsNotePrompt = getAuthorsNotePrompt();
    const tokenCounter1 = authorsNotePrompt ? await getTokenCountAsync(authorsNotePrompt) : 0;
    $('#extension_floating_prompt_token_counter').text(tokenCounter1);

    const charaPrompt = getEditingNotePrompt('chara');
    $('#extension_floating_chara_token_counter').text(charaPrompt ? await getTokenCountAsync(charaPrompt) : 0);

    const personaPrompt = getEditingNotePrompt('persona');
    $('#extension_floating_persona_token_counter').text(personaPrompt ? await getTokenCountAsync(personaPrompt) : 0);

    const tokenCounter3 = extension_settings.note.default ? await getTokenCountAsync(extension_settings.note.default) : 0;
    $('#extension_floating_default_token_counter').text(tokenCounter3);
}

function onAllowWIScanCheckboxChanged() {
    extension_settings.note.allowWIScan = !!$(this).prop('checked');
    updateSettings();
}

/**
 * Inject author's note options and setup event listeners.
 */
// Inserts the extension first since it's statically imported
export function initAuthorsNote() {
    const scenarioExample = t`Example:\n[Scenario: wacky adventures; Genre: romantic comedy; Style: verbose, creative]`;
    $('#extension_floating_chara, #extension_floating_default').attr('placeholder', scenarioExample);
    $('#extension_floating_persona').attr('placeholder', t`Example:\n[{{user}} speaks formally and never swears.]`);
    $('#extension_floating_prompt').on('input', onExtensionFloatingPromptInput);
    $('#extension_floating_interval').on('input', onExtensionFloatingIntervalInput);
    $('#extension_floating_depth').on('input', onExtensionFloatingDepthInput);
    for (const slotName of Object.keys(noteSlots)) {
        const slot = noteSlots[slotName];
        $(`#extension_floating_${slotName}`).on('input', function () { onNotePromptInput(slotName, String($(this).val() ?? '')); });
        $(slot.checkbox).on('input', function () { onNoteEnabledChanged(slotName, !!$(this).prop('checked')); });
        $(`input[name="${slot.radioName}"]`).on('change', function () { onNotePositionChanged(slotName, $(this).val()); });
        $(`#extension_floating_${slotName}_profile`).on('change', function () { onNoteProfileSelected(slotName, String($(this).val() ?? '')); });
    }
    $('#extension_floating_chara_per_persona').on('input', function () { onCharaPerPersonaChanged(!!$(this).prop('checked')); });
    $('#extension_floating_chara_notes')
        .on('change', '.an-note-toggle', function () {
            onCharaNoteMixChanged(String($(this).closest('[data-an-note-id]').attr('data-an-note-id') ?? ''), !!$(this).prop('checked'));
        })
        .on('click', '.an-note-open', function () {
            onCharaNoteOpened(String($(this).closest('[data-an-note-id]').attr('data-an-note-id') ?? ''));
        });
    $(document).on('click', '[data-an-profile-action]', function () {
        if ($(this).hasClass('disabled')) {
            return;
        }
        const slotName = String($(this).data('an-profile-slot'));
        const action = String($(this).data('an-profile-action'));
        if (!noteSlots[slotName]) {
            return;
        }
        if (action === 'new') {
            onNewNoteProfile(slotName);
        } else if (action === 'rename') {
            onRenameNoteProfile(slotName);
        } else if (action === 'delete') {
            onDeleteNoteProfile(slotName);
        }
    });
    $('#extension_floating_default').on('input', onExtensionFloatingDefaultInput);
    $('#extension_default_depth').on('input', onDefaultDepthInput);
    $('#extension_default_interval').on('input', onDefaultIntervalInput);
    $('#extension_floating_allow_wi_scan').on('input', onAllowWIScanCheckboxChanged);
    $('#extension_floating_role').on('input', onExtensionFloatingRoleInput);
    $('#extension_default_role').on('input', onExtensionDefaultRoleInput);
    $('input[name="extension_floating_position"]').on('change', onExtensionFloatingPositionInput);
    $('input[name="extension_default_position"]').on('change', onDefaultPositionInput);
    $('#ANClose').on('click', function () {
        const panel = $('#floatingPrompt');
        if (returnFocusToChatTools && panel.get(0)?.contains(document.activeElement)) {
            document.getElementById('options_button')?.focus();
        }
        returnFocusToChatTools = false;
        panel.transition({
            opacity: 0,
            duration: animation_duration,
            easing: 'ease-in-out',
        });
        setTimeout(function () { panel.hide(); }, animation_duration);
    });
    $('#option_toggle_AN').on('click', onANMenuItemClick);
    findInNotePanel('[data-an-tab]').on('click', function () {
        setAuthorsNoteTab(String($(this).attr('data-an-tab') || 'chat'));
    });
    findInNotePanel('.an-tabs').on('keydown', function (event) {
        const tabs = Array.from(this.querySelectorAll('[role="tab"]'));
        const index = tabs.indexOf(event.target);
        if (index < 0 || !tabs.length) {
            return;
        }
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            event.preventDefault();
            const next = tabs[(index + 1) % tabs.length];
            next?.focus();
            setAuthorsNoteTab(String(next?.getAttribute('data-an-tab') || 'chat'));
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            event.preventDefault();
            const prev = tabs[(index - 1 + tabs.length) % tabs.length];
            prev?.focus();
            setAuthorsNoteTab(String(prev?.getAttribute('data-an-tab') || 'chat'));
        }
    });
    $(document).on('click', '#persona_author_note_button, #persona_author_note_open_button', function () {
        openAuthorsNotePanel('persona');
    });
    $('#an_open_persona_management').on('click', function () {
        $('#ANClose').trigger('click');
        if (globalThis.NeconyanShell?.openTab) {
            globalThis.NeconyanShell.openTab('characters', 'persona');
            return;
        }
        if (!$('#PersonaManagement').hasClass('openDrawer')) {
            $('#persona-management-button > .drawer-toggle').trigger('click');
        }
    });

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'note',
        callback: setNoteTextCommand,
        returns: 'current author\'s note',
        unnamedArgumentList: [
            new SlashCommandArgument(
                'text', [ARGUMENT_TYPE.STRING], false,
            ),
        ],
        helpString: `
            <div>
                Sets an author's note for the currently selected chat if specified and returns the current note.
            </div>
        `,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'note-depth',
        aliases: ['depth'],
        callback: setNoteDepthCommand,
        returns: 'current author\'s note depth',
        unnamedArgumentList: [
            new SlashCommandArgument(
                'number', [ARGUMENT_TYPE.NUMBER], false,
            ),
        ],
        helpString: `
            <div>
                Sets an author's note depth for in-chat positioning if specified and returns the current depth.
            </div>
        `,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'note-frequency',
        aliases: ['freq', 'note-freq'],
        callback: setNoteIntervalCommand,
        returns: 'current author\'s note insertion frequency',
        namedArgumentList: [],
        unnamedArgumentList: [
            new SlashCommandArgument(
                'number', [ARGUMENT_TYPE.NUMBER], false,
            ),
        ],
        helpString: `
            <div>
                Sets an author's note insertion frequency if specified and returns the current frequency.
            </div>
        `,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'note-position',
        callback: setNotePositionCommand,
        aliases: ['pos', 'note-pos'],
        returns: 'current author\'s note insertion position',
        namedArgumentList: [],
        unnamedArgumentList: [
            new SlashCommandArgument(
                'position', [ARGUMENT_TYPE.STRING], false, false, null, ['before', 'after', 'chat'],
            ),
        ],
        helpString: `
            <div>
                Sets an author's note position if specified and returns the current position.
            </div>
        `,
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'note-role',
        callback: setNoteRoleCommand,
        returns: 'current author\'s note chat insertion role',
        namedArgumentList: [],
        unnamedArgumentList: [
            new SlashCommandArgument(
                'role', [ARGUMENT_TYPE.STRING], false, false, null, ['system', 'user', 'assistant'],
            ),
        ],
        helpString: `
            <div>
                Sets an author's note chat insertion role if specified and returns the current role.
            </div>
        `,
    }));
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.GROUP_UPDATED, onChatChanged);
    eventSource.on(event_types.PERSONA_CHANGED, onChatChanged);
    eventSource.on(event_types.PERSONA_DELETED, onPersonaDeleted);

    registerAuthorsNoteMacros();
}

function registerAuthorsNoteMacros() {
    if (power_user.experimental_macro_engine) {
        macros.register('authorsNote', {
            category: MacroCategory.PROMPTS,
            description: t`The contents of the Author's Note`,
            handler: () => getAuthorsNotePrompt(),
        });
        macros.register('charAuthorsNote', {
            category: MacroCategory.PROMPTS,
            description: t`The contents of the Character Author's Note`,
            handler: () => getActiveNotePrompt('chara'),
        });
        macros.register('personaAuthorsNote', {
            category: MacroCategory.PROMPTS,
            description: t`The contents of the Persona Author's Note`,
            handler: () => getActiveNotePrompt('persona'),
        });
        macros.register('defaultAuthorsNote', {
            category: MacroCategory.PROMPTS,
            description: t`The contents of the Default Author's Note`,
            handler: () => extension_settings.note.default ?? '',
        });
    } else {
        // TODO: Remove this when the experimental macro engine is replacing the old macro engine
        MacrosParser.registerMacro('authorsNote',
            () => getAuthorsNotePrompt(),
            t`The contents of the Author's Note`,
        );
        MacrosParser.registerMacro('charAuthorsNote',
            () => getActiveNotePrompt('chara'),
            t`The contents of the Character Author's Note`,
        );
        MacrosParser.registerMacro('personaAuthorsNote',
            () => getActiveNotePrompt('persona'),
            t`The contents of the Persona Author's Note`,
        );
        MacrosParser.registerMacro('defaultAuthorsNote',
            () => extension_settings.note.default ?? '',
            t`The contents of the Default Author's Note`,
        );
    }
}
