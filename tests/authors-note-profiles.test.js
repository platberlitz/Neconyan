import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    DEFAULT_NOTE_PROFILE_ID,
    captureScopedAuthorsNotes,
    composeAuthorsNote,
    ensurePersonaNoteLibrary,
    findCharacterNoteEntry,
    findGroupCharacterNoteEntry,
    findGroupMemberNoteEntries,
    getActiveNoteProfileId,
    getActiveNoteProfileIds,
    getNoteProfiles,
    getPersonaNoteEntry,
    isAuthorsNoteActive,
    resolveActiveAuthorsNote,
    resolveActiveNoteProfiles,
    resolveNoteProfile,
} from '../public/scripts/authors-note-profiles.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const notesSource = fs.readFileSync(path.join(repoRoot, 'public', 'scripts', 'authors-note.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');

const profiled = {
    name: 'individual:Nova',
    useChara: true,
    profiles: [
        { id: 'calm', name: 'Calm', prompt: 'Slow and quiet.', position: 1 },
        { id: 'chaos', name: 'Chaos', prompt: 'Everything explodes.', position: 2 },
    ],
    activeProfile: 'calm',
    perPersona: true,
    personaProfiles: { 'sam.png': 'chaos', 'gone.png': 'deleted-profile' },
};

describe('Author\'s Note profiles', () => {
    test('a note saved before profiles reads as one Default profile', () => {
        const legacy = { name: 'individual:Nova', prompt: 'Old note', position: 2, useChara: true };

        expect(getNoteProfiles(legacy)).toEqual([{ id: DEFAULT_NOTE_PROFILE_ID, name: 'Default', prompt: 'Old note', position: 2 }]);
        expect(getActiveNoteProfileId(legacy, 'sam.png')).toBe(DEFAULT_NOTE_PROFILE_ID);
        expect(getNoteProfiles(null)).toEqual([]);
        expect(getActiveNoteProfileId(null)).toBeNull();
    });

    test('the persona pick wins only while the note remembers profiles per persona', () => {
        expect(resolveNoteProfile(profiled, 'sam.png').id).toBe('chaos');
        expect(resolveNoteProfile(profiled, 'alex.png').prompt).toBe('');
        expect(resolveNoteProfile(profiled, 'gone.png').prompt).toBe('');
        expect(resolveNoteProfile({ ...profiled, perPersona: false }, 'sam.png').id).toBe('calm');
        expect(resolveNoteProfile({ ...profiled, activeProfile: 'missing' }, 'alex.png').prompt).toBe('');
        expect(resolveNoteProfile({ ...profiled, activeProfile: 'missing', profiles: [...profiled.profiles].reverse() }, 'alex.png').prompt).toBe('');
    });

    test('finds the character note under the key the browser saves', () => {
        const chara = [{ name: 'Old', prompt: 'legacy' }, { name: 'individual:Nova', prompt: 'current' }];

        expect(findCharacterNoteEntry(chara, 'Nova.png').prompt).toBe('current');
        expect(findCharacterNoteEntry([{ name: 'Old', prompt: 'legacy' }], 'Old.png').prompt).toBe('legacy');
        expect(findCharacterNoteEntry([{ name: 'individual:Mira.png', prompt: 'full name' }], 'Mira.png').prompt).toBe('full name');
        expect(findCharacterNoteEntry(chara, 'Absent.png')).toBeNull();
        expect(findCharacterNoteEntry(undefined, 'Nova.png')).toBeNull();
    });

    test('persona notes are looked up by the persona avatar only', () => {
        const store = { 'sam.png': { useNote: true, prompt: 'Formal speech.', position: 1 } };

        expect(getPersonaNoteEntry(store, 'sam.png')).toBe(store['sam.png']);
        expect(getPersonaNoteEntry(store, 'toString')).toBeNull();
        expect(getPersonaNoteEntry(store, '')).toBeNull();
        expect(getPersonaNoteEntry([], 'sam.png')).toBeNull();
    });

    test('captures the profile in effect for the server', () => {
        const persona = {
            useNote: true,
            profiles: [{ id: 'p1', name: 'Formal', prompt: 'Formal speech.', position: 1 }],
            activeProfile: 'p1',
        };

        expect(captureScopedAuthorsNotes(profiled, persona, 'sam.png')).toEqual({
            scoped: { useChara: true, notes: [{ prompt: 'Everything explodes.', position: 2 }] },
            persona: { useNote: true, prompt: 'Formal speech.', position: 1 },
        });
        expect(captureScopedAuthorsNotes(null, null, 'sam.png')).toEqual({ scoped: null, persona: null });
    });
});

describe('mixing character notes', () => {
    const mixed = {
        ...profiled,
        profiles: [
            ...profiled.profiles,
            { id: 'rain', name: 'Rain', prompt: 'It always rains.', position: 1 },
        ],
    };

    test('notes saved before mixing keep the single note they had in use', () => {
        expect(getActiveNoteProfileIds(profiled, 'sam.png')).toEqual(['chaos']);
        expect(getActiveNoteProfileIds(profiled, 'alex.png')).toEqual([DEFAULT_NOTE_PROFILE_ID]);
        expect(getActiveNoteProfileIds(profiled, 'gone.png')).toEqual([]);
        expect(getActiveNoteProfileIds({ name: 'individual:Nova', prompt: 'Old note', position: 2 })).toEqual([DEFAULT_NOTE_PROFILE_ID]);
        expect(getActiveNoteProfileIds(null)).toEqual([]);
    });

    test('a shared mix uses every ticked note in list order', () => {
        const entry = { ...mixed, perPersona: false, activeProfiles: ['rain', 'calm', 'missing'] };

        expect(getActiveNoteProfileIds(entry, 'sam.png')).toEqual(['calm', 'rain']);
        expect(resolveActiveNoteProfiles(entry, 'sam.png').map(profile => profile.name)).toEqual(['Calm', 'Rain']);
    });

    test('each persona keeps its own mix without inheriting the shared one', () => {
        const entry = {
            ...mixed,
            activeProfiles: ['calm'],
            personaActiveProfiles: { 'sam.png': ['rain', 'chaos'], 'mo.png': [] },
        };

        expect(getActiveNoteProfileIds(entry, 'sam.png')).toEqual(['chaos', 'rain']);
        expect(getActiveNoteProfileIds(entry, 'mo.png')).toEqual([]);
        expect(getNoteProfiles(entry, 'alex.png').map(note => note.prompt)).toEqual(['']);
        const empty = captureScopedAuthorsNotes({ ...entry, useChara: true }, null, 'alex.png');
        expect(composeAuthorsNote('Chat note', empty.scoped.notes.map(note => ({ ...note, enabled: true })))).toBe('Chat note');
        expect(getActiveNoteProfileIds({ ...entry, perPersona: false }, 'sam.png')).toEqual(['calm']);
    });

    test('an empty mix is kept as no notes rather than reset to the first one', () => {
        expect(getActiveNoteProfileIds({ ...mixed, perPersona: false, activeProfiles: [] })).toEqual([]);
    });

    test('captures every ticked note for the server', () => {
        const entry = { ...mixed, personaActiveProfiles: { 'sam.png': ['chaos', 'rain'] } };

        expect(captureScopedAuthorsNotes(entry, null, 'sam.png')).toEqual({
            scoped: {
                useChara: true,
                notes: [
                    { prompt: 'Everything explodes.', position: 2 },
                    { prompt: 'It always rains.', position: 1 },
                ],
            },
            persona: null,
        });
    });
});

describe('saved character note libraries', () => {
    const library = { profiles: [
        { id: 'own', name: 'My tone', prompt: 'Persona tone', position: 2 },
        { id: 'extra', name: 'Extra', prompt: 'Persona setting', position: 1 },
    ], activeProfile: 'own', activeProfiles: ['extra', 'own', 'missing'] };
    const entry = { ...profiled, personaNoteLibraries: { 'sam.png': library } };

    test('the persona library wins over shared notes and legacy selections', () => {
        expect(getNoteProfiles(entry, 'sam.png')).toEqual(library.profiles);
        expect(resolveNoteProfile(entry, 'sam.png').prompt).toBe('Persona tone');
        expect(getActiveNoteProfileIds(entry, 'sam.png')).toEqual(['own', 'extra']);
        expect(getNoteProfiles(entry, 'alex.png').map(note => note.prompt)).toEqual(['']);
        expect(resolveNoteProfile({ ...entry, perPersona: false }, 'sam.png').id).toBe('calm');
    });

    test('reply snapshots use only the selected persona library, including an empty selection', () => {
        expect(captureScopedAuthorsNotes(entry, null, 'sam.png').scoped).toEqual({ useChara: true, notes: [
            { prompt: 'Persona tone', position: 2 }, { prompt: 'Persona setting', position: 1 },
        ] });
        const empty = { ...entry, personaNoteLibraries: { 'sam.png': { ...library, activeProfiles: [] } } };
        expect(captureScopedAuthorsNotes(empty, null, 'sam.png').scoped.notes).toEqual([]);
    });

    test.each([null, [], 'bad', {}, { profiles: [] }, { profiles: [null, { id: '' }] }])('malformed libraries fall back to existing notes: %p', value => {
        const broken = { ...entry, personaNoteLibraries: { 'sam.png': value } };
        expect(resolveNoteProfile(broken, 'sam.png').id).toBe('chaos');
    });

    test('inherited properties are not treated as a persona library', () => {
        const inherited = { ...entry, personaNoteLibraries: Object.create({ 'sam.png': library }) };
        expect(resolveNoteProfile(inherited, 'sam.png').id).toBe('chaos');
    });

    test('legacy selections scope the visible collection before its first edit', () => {
        expect(getNoteProfiles(profiled, 'sam.png').map(note => note.id)).toEqual(['chaos']);
        const saved = structuredClone(profiled);
        expect(ensurePersonaNoteLibrary(saved, 'sam.png').profiles.map(note => note.id)).toEqual(['chaos']);
        expect(saved.profiles).toEqual(profiled.profiles);
        expect(ensurePersonaNoteLibrary(saved, 'alex.png').profiles.map(note => note.prompt)).toEqual(['']);
    });

    test('repairs full-list copies without losing edits or new inactive notes', () => {
        const saved = structuredClone(profiled);
        saved.personaNoteLibraries = { 'sam.png': {
            profiles: [...saved.profiles, { id: 'new', name: 'Unticked', prompt: 'My saved note', position: 1 }],
            activeProfile: 'chaos', activeProfiles: ['chaos'],
        } };
        expect(getNoteProfiles(saved, 'sam.png').map(note => note.id)).toEqual(['chaos', 'new']);
        const owned = ensurePersonaNoteLibrary(saved, 'sam.png');
        expect(owned.inheritedProfiles).toEqual([profiled.profiles[0]]);
        owned.activeProfiles = [];
        expect(getNoteProfiles(JSON.parse(JSON.stringify(saved)), 'sam.png').map(note => note.id)).toEqual(['chaos', 'new']);
        expect(captureScopedAuthorsNotes(saved, null, 'sam.png').scoped.notes).toEqual([]);
        expect(getNoteProfiles({ ...saved, perPersona: false }).map(note => note.id)).toEqual(['calm', 'chaos']);
    });

    test('keeps renamed, rewritten and repositioned inactive profiles from old copies', () => {
        for (const change of [{ name: 'Renamed' }, { prompt: 'Edited' }, { position: 0 }]) {
            const saved = structuredClone(profiled);
            saved.personaNoteLibraries = { 'sam.png': { profiles: [{ ...saved.profiles[0], ...change }, saved.profiles[1]], activeProfiles: [] } };
            expect(getNoteProfiles(saved, 'sam.png').map(note => note.id)).toEqual(['calm', 'chaos']);
        }
    });

    test('a first opt-in assigns the shared collection once, never to later personas', () => {
        const saved = { ...structuredClone(profiled), personaProfiles: {}, perPersona: true };
        ensurePersonaNoteLibrary(saved, 'first.png', { adoptShared: true });
        expect(getNoteProfiles(saved, 'first.png')).toEqual(profiled.profiles);
        expect(ensurePersonaNoteLibrary(saved, 'second.png', { adoptShared: true }).profiles.map(note => note.prompt)).toEqual(['']);
    });
});

describe('combining Author\'s Notes', () => {
    const note = (prompt, position, enabled = true) => ({ enabled, prompt, position });

    test('without character or persona notes the chat note is used as is', () => {
        expect(composeAuthorsNote('Chat', [])).toBe('Chat');
        expect(composeAuthorsNote('Chat', [note('Char', 0, false), note('Persona', 0, false)])).toBe('Chat');
    });

    test('keeps the single character note behaviour', () => {
        expect(composeAuthorsNote('Chat', [note('Char', 0)])).toBe('Char');
        expect(composeAuthorsNote('Chat', [note('Char', 1)])).toBe('Char\nChat');
        expect(composeAuthorsNote('Chat', [note('Char', 2)])).toBe('Chat\nChar');
    });

    test('mixes character and persona notes around the chat note', () => {
        expect(composeAuthorsNote('Chat', [note('Char', 1), note('Persona', 1)])).toBe('Char\nPersona\nChat');
        expect(composeAuthorsNote('Chat', [note('Char', 2), note('Persona', 1)])).toBe('Persona\nChat\nChar');
        expect(composeAuthorsNote('Chat', [note('Char', 0), note('Persona', 2)])).toBe('Char\nPersona');
        expect(composeAuthorsNote('Chat', [note('Char', 0), note('Persona', 0)])).toBe('Char\nPersona');
        expect(composeAuthorsNote('', [note('', 1), note('Persona', 2)])).toBe('Persona');
    });
});

describe('resolving active Author\'s Notes across chat, character and persona scopes', () => {
    test('checks insertion frequency like the floating prompt', () => {
        expect(isAuthorsNoteActive(0, 1)).toBe(false);
        expect(isAuthorsNoteActive(-1, 2)).toBe(false);
        expect(isAuthorsNoteActive(null, 1)).toBe(false);
        expect(isAuthorsNoteActive('', 1)).toBe(false);
        expect(isAuthorsNoteActive(1, 0)).toBe(true);
        expect(isAuthorsNoteActive('1', 0)).toBe(true);
        expect(isAuthorsNoteActive(2, 0)).toBe(false);
        expect(isAuthorsNoteActive(2, 1)).toBe(false);
        expect(isAuthorsNoteActive(2, 2)).toBe(true);
        expect(isAuthorsNoteActive(2, 3)).toBe(false);
        expect(isAuthorsNoteActive(2, 4)).toBe(true);
    });

    test('resolves chat, per-persona character libraries and persona notes together', () => {
        const noteSettings = {
            default: 'Default note',
            defaultInterval: 1,
            chara: [{
                name: 'individual:Nova',
                useChara: true,
                perPersona: true,
                profiles: [{ id: 'shared', name: 'Shared', prompt: 'Shared char note', position: 1 }],
                activeProfiles: ['shared'],
                personaNoteLibraries: {
                    'sam.png': {
                        profiles: [
                            { id: 'tone', name: 'Tone', prompt: 'Sam character tone', position: 1 },
                            { id: 'rule', name: 'Rule', prompt: 'Sam character rule', position: 2 },
                        ],
                        activeProfile: 'tone',
                        activeProfiles: ['tone', 'rule'],
                    },
                },
            }],
            persona: {
                'sam.png': { useNote: true, prompt: 'Sam persona note', position: 1 },
            },
        };

        expect(resolveActiveAuthorsNote({
            chatMetadata: { note_prompt: 'Chat note' },
            noteSettings,
            characterAvatar: 'Nova.png',
            personaAvatar: 'sam.png',
            userMessages: 1,
        })).toBe('Sam character tone\nSam persona note\nChat note\nSam character rule');

        // Explicitly cleared chat note does not fall back to default.
        expect(resolveActiveAuthorsNote({
            chatMetadata: { note_prompt: '' },
            noteSettings,
            characterAvatar: 'Nova.png',
            personaAvatar: 'alex.png',
            userMessages: 1,
        })).toBe('');

        // Insertion frequency 0 disables all Author's Notes.
        expect(resolveActiveAuthorsNote({
            chatMetadata: { note_prompt: 'Chat note', note_interval: 0 },
            noteSettings,
            characterAvatar: 'Nova.png',
            personaAvatar: 'sam.png',
            userMessages: 1,
        })).toBe('');

        // Insertion frequency > 1 activates only on matching user message counts.
        expect(resolveActiveAuthorsNote({
            chatMetadata: { note_prompt: 'Chat note', note_interval: 2 },
            noteSettings,
            characterAvatar: 'Nova.png',
            personaAvatar: 'sam.png',
            userMessages: 1,
        })).toBe('');
        expect(resolveActiveAuthorsNote({
            chatMetadata: { note_prompt: 'Chat note', note_interval: 2 },
            noteSettings,
            characterAvatar: 'Nova.png',
            personaAvatar: 'sam.png',
            userMessages: 2,
        })).toBe('Sam character tone\nSam persona note\nChat note\nSam character rule');
    });

    test('resolves group character notes from chat metadata or legacy group entries', () => {
        const legacyChara = [
            { name: 'group:grp-1:Kit', useChara: false, prompt: '' },
            { name: 'group:grp-1:Nova', useChara: true, prompt: 'Legacy group note', position: 0 },
        ];
        expect(findGroupCharacterNoteEntry(legacyChara, 'grp-1', ['Kit.png', 'Nova.png'])?.prompt).toBe('Legacy group note');

        const metadataNote = { name: 'group:grp-1', useChara: true, prompt: 'Saved group note', position: 2 };
        expect(findGroupCharacterNoteEntry(legacyChara, 'grp-1', ['Nova.png'], metadataNote)).toBe(metadataNote);

        expect(resolveActiveAuthorsNote({
            chatMetadata: { note_prompt: 'Chat note' },
            noteSettings: { chara: legacyChara },
            groupId: 'grp-1',
            groupAvatars: ['Kit.png', 'Nova.png'],
            userMessages: 1,
        })).toBe('Legacy group note');
    });

    test('adds each present member\'s own note from the equipped persona\'s collection', () => {
        const chara = [
            { name: 'individual:Kit', useChara: true, prompt: 'Kit solo rule', position: 2 },
            { name: 'individual:Nova', useChara: false, prompt: 'Nova switched off', position: 1 },
            {
                name: 'individual:Mira',
                useChara: true,
                perPersona: true,
                profiles: [{ id: 'shared', name: 'Shared', prompt: 'Mira shared note', position: 1 }],
                activeProfiles: ['shared'],
                personaNoteLibraries: {
                    'sam.png': {
                        scopeVersion: 1,
                        profiles: [{ id: 'sam', name: 'Sam', prompt: 'Mira note for Sam', position: 1 }],
                        activeProfiles: ['sam'],
                    },
                },
            },
        ];
        expect(findGroupMemberNoteEntries(chara, ['Kit.png', 'Kit.png', 'Absent.png', 'Mira.png']).map(entry => entry.name))
            .toEqual(['individual:Kit', 'individual:Mira']);

        const groupNote = { name: 'group:grp-1', useChara: true, prompt: 'Group note', position: 1 };
        const resolve = (memberAvatars, personaAvatar) => resolveActiveAuthorsNote({
            chatMetadata: { note_prompt: 'Chat note', note_chara: groupNote },
            noteSettings: { chara },
            groupId: 'grp-1',
            groupAvatars: memberAvatars,
            memberAvatars,
            personaAvatar,
            userMessages: 1,
        });

        // Group note first, then members in order; before notes, the chat note, then after notes.
        expect(resolve(['Kit.png', 'Nova.png', 'Mira.png'], 'sam.png')).toBe('Group note\nMira note for Sam\nChat note\nKit solo rule');
        // Another persona sees an empty collection for Mira, never Sam's note or the shared list.
        expect(resolve(['Kit.png', 'Nova.png', 'Mira.png'], 'alex.png')).toBe('Group note\nChat note\nKit solo rule');
        // Away or muted members are left out by the caller.
        expect(resolve(['Nova.png'], 'sam.png')).toBe('Group note\nChat note');
        // Solo chats never pick up other characters' notes.
        expect(resolveActiveAuthorsNote({
            chatMetadata: { note_prompt: 'Chat note' },
            noteSettings: { chara },
            characterAvatar: 'Nova.png',
            memberAvatars: ['Kit.png'],
            userMessages: 1,
        })).toBe('Chat note');
    });

    test('captures member notes after a switched-off group note', () => {
        const groupNote = { useChara: false, prompt: 'Group off', position: 1 };
        const member = { useChara: true, prompt: 'Member on', position: 2 };
        expect(captureScopedAuthorsNotes(groupNote, null, '', [member]).scoped).toEqual({
            useChara: true,
            notes: [{ prompt: 'Member on', position: 2 }],
        });
        expect(captureScopedAuthorsNotes(groupNote, null, '', [{ ...member, useChara: false }]).scoped).toEqual({
            useChara: false,
            notes: [{ prompt: 'Group off', position: 1 }],
        });
    });
});

describe('Author\'s Note panel wiring', () => {
    test('character notes are a tickable list and the persona note keeps its profile picker', () => {
        expect(indexHtml).toContain('id="extension_floating_chara_notes"');
        expect(indexHtml).toContain('id="extension_floating_chara_editing"');
        expect(indexHtml).not.toContain('id="extension_floating_chara_profile"');
        expect(indexHtml).toContain('id="extension_floating_persona_profile"');
        expect(notesSource).toContain('.on(\'change\', \'.an-note-toggle\'');
        expect(notesSource).toContain('.on(\'click\', \'.an-note-open\'');
        for (const slot of ['chara', 'persona']) {
            expect(indexHtml).toContain(`id="extension_floating_${slot}"`);
            expect(indexHtml).toContain(`id="extension_floating_${slot}_token_counter"`);
            for (const action of ['new', 'rename', 'delete']) {
                expect(indexHtml).toContain(`data-an-profile-slot="${slot}" data-an-profile-action="${action}"`);
            }
        }
        expect(indexHtml).toContain('id="extension_use_floating_persona"');
        expect(indexHtml).toContain('name="extension_floating_persona_position"');
        expect(indexHtml).toContain('id="extension_floating_chara_per_persona"');
    });

    test('the browser combines notes through the shared helper and follows persona changes', () => {
        expect(notesSource).toContain([
            'prompt = composeAuthorsNote(prompt, [',
            '            ...getNoteParts(\'chara\', charaNote),',
            '            ...memberNotes.flatMap(note => getNoteParts(\'chara\', note)),',
            '            ...getNoteParts(\'persona\', getPersonaNote()),',
            '        ]);',
        ].join('\n'));
        expect(notesSource).toContain('return groupContextMembers(chat_metadata, group, [speaker])');
        expect(notesSource).toContain('eventSource.on(event_types.PERSONA_CHANGED, onChatChanged);');
        expect(notesSource).toContain('personaAuthorsNote');
    });
});
