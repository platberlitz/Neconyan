import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
    CHARACTER_CAST_EXTENSION_KEY,
    CHARACTER_CAST_MAX_ALIASES,
    CHARACTER_CAST_MAX_MEMBERS,
    CHARACTER_CAST_VERSION,
    findCastMember,
    getCastLookupNames,
    getCastMemberLookupNames,
    getCastNames,
    getCharacterCast,
    isUnknownCastVersion,
    normalizeCharacterCast,
    relinkCastAvatar,
    resolveCastMember,
    suggestCastFromName,
} from '../public/scripts/character-cast.js';

const card = (avatar, cast, extra = {}) => ({
    avatar,
    name: extra.name ?? 'Kaveh & Alhaitham',
    ...extra,
    data: { name: extra.name ?? 'Kaveh & Alhaitham', ...(extra.data ?? {}), extensions: { [CHARACTER_CAST_EXTENSION_KEY]: cast } },
});

const solo = (avatar, name, nickname) => ({
    avatar,
    name,
    data: { name, ...(nickname ? { nickname } : {}), extensions: {} },
});

describe('cast constants', () => {
    it('uses the documented key, version and caps', () => {
        expect(CHARACTER_CAST_EXTENSION_KEY).toBe('neconyan_cast');
        expect(CHARACTER_CAST_VERSION).toBe(1);
        expect(CHARACTER_CAST_MAX_MEMBERS).toBe(8);
        expect(CHARACTER_CAST_MAX_ALIASES).toBe(4);
    });
});

describe('isUnknownCastVersion', () => {
    it('flags only plain objects with a version other than 1', () => {
        expect(isUnknownCastVersion({ version: 2, members: [] })).toBe(true);
        expect(isUnknownCastVersion({ version: '1', members: [] })).toBe(true);
        expect(isUnknownCastVersion({ version: null })).toBe(true);
        expect(isUnknownCastVersion({ version: 1, members: [] })).toBe(false);
        expect(isUnknownCastVersion({ members: [] })).toBe(false);
        expect(isUnknownCastVersion(null)).toBe(false);
        expect(isUnknownCastVersion([{ version: 2 }])).toBe(false);
        expect(isUnknownCastVersion('cast')).toBe(false);
    });
});

describe('normalizeCharacterCast', () => {
    it('returns a clean version 1 cast with members in order', () => {
        expect(normalizeCharacterCast({
            version: 1,
            members: [
                { name: '  Kaveh  ', avatar: 'Kaveh.png', aliases: [' Kav '], extra: 'dropped' },
                { name: 'Alhaitham' },
            ],
            extra: 'dropped',
        })).toEqual({
            version: 1,
            members: [
                { name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav'] },
                { name: 'Alhaitham', avatar: null },
            ],
        });
    });

    it('treats a missing version as version 1', () => {
        expect(normalizeCharacterCast({ members: [{ name: 'Kaveh' }] })).toEqual({ version: 1, members: [{ name: 'Kaveh', avatar: null }] });
    });

    it('reads unknown versions and malformed values as no cast', () => {
        expect(normalizeCharacterCast({ version: 2, members: [{ name: 'Kaveh' }] })).toBeNull();
        expect(normalizeCharacterCast({ version: 1, members: 'Kaveh' })).toBeNull();
        expect(normalizeCharacterCast({ version: 1 })).toBeNull();
        expect(normalizeCharacterCast({ version: 1, members: [] })).toBeNull();
        expect(normalizeCharacterCast({ version: 1, members: [null, 'Kaveh', { name: '' }] })).toBeNull();
        expect(normalizeCharacterCast([{ name: 'Kaveh' }])).toBeNull();
        expect(normalizeCharacterCast(null)).toBeNull();
        expect(normalizeCharacterCast(undefined)).toBeNull();
        expect(normalizeCharacterCast('cast')).toBeNull();
    });

    it('requires single-line names of 1 to 100 characters', () => {
        const cast = normalizeCharacterCast({
            version: 1,
            members: [
                { name: '   ' },
                { name: 42 },
                { name: 'x'.repeat(101) },
                { name: 'Two\nLines' },
                { name: 'Tab\tName' },
                { name: 'Line\u2028Separator' },
                { name: 'y'.repeat(100) },
                { name: 'Kaveh' },
            ],
        });
        expect(cast.members.map(member => member.name)).toEqual(['y'.repeat(100), 'Kaveh']);
    });

    it('keeps the first of names that differ only by case', () => {
        const cast = normalizeCharacterCast({
            version: 1,
            members: [{ name: 'Kaveh', avatar: 'a.png' }, { name: 'KAVEH', avatar: 'b.png' }, { name: ' kaveh ' }],
        });
        expect(cast.members).toEqual([{ name: 'Kaveh', avatar: 'a.png' }]);
    });

    it('keeps the first 8 valid members', () => {
        const members = [{ name: '' }, ...Array.from({ length: 10 }, (_, index) => ({ name: `Member ${index + 1}` }))];
        const cast = normalizeCharacterCast({ version: 1, members });
        expect(cast.members).toHaveLength(8);
        expect(cast.members[0].name).toBe('Member 1');
        expect(cast.members[7].name).toBe('Member 8');
    });

    it('keeps only plain .png basenames as links', () => {
        const avatars = [
            'Kaveh.png', 'kaveh.PNG', 'Kaveh.webp', '.png', 'dir/Kaveh.png', 'dir\\Kaveh.png', '..png', 'a..b.png',
            'line\nbreak.png', 42, null, undefined, '',
        ];
        const linked = avatars.map(avatar => normalizeCharacterCast({ version: 1, members: [{ name: 'Kaveh', avatar }] }).members[0].avatar);
        expect(linked).toEqual(['Kaveh.png', ...Array(avatars.length - 1).fill(null)]);
    });

    it('unlinks a member that points at the card itself, comparing file names exactly', () => {
        const value = { version: 1, members: [{ name: 'Kaveh', avatar: 'Duo.png' }, { name: 'Alhaitham', avatar: 'duo.png' }] };
        expect(normalizeCharacterCast(value, { selfAvatar: 'Duo.png' }).members).toEqual([
            { name: 'Kaveh', avatar: null },
            { name: 'Alhaitham', avatar: 'duo.png' },
        ]);
        expect(normalizeCharacterCast(value).members[0].avatar).toBe('Duo.png');
    });

    it('cleans aliases: trimmed, single-line, unique, not the own name, at most 4, omitted when empty', () => {
        const cast = normalizeCharacterCast({
            version: 1,
            members: [
                { name: 'Kaveh', aliases: [' Kav ', 'kav', 'KAVEH', '', 'Two\nLines', 7, 'z'.repeat(101), 'Architect', 'Kavy', 'Mehrak', 'Fifth'] },
                { name: 'Alhaitham', aliases: ['alhaitham', '  '] },
                { name: 'Tighnari', aliases: 'Forest Watcher' },
                { name: 'Cyno', aliases: [] },
            ],
        });
        expect(cast.members).toEqual([
            { name: 'Kaveh', avatar: null, aliases: ['Kav', 'Architect', 'Kavy', 'Mehrak'] },
            { name: 'Alhaitham', avatar: null },
            { name: 'Tighnari', avatar: null },
            { name: 'Cyno', avatar: null },
        ]);
        expect(Object.keys(cast.members[0])).toEqual(['name', 'avatar', 'aliases']);
    });

    it('does not change the input', () => {
        const value = { version: 1, members: [{ name: ' Kaveh ', aliases: ['Kav', 'kav'] }] };
        const copy = structuredClone(value);
        normalizeCharacterCast(value);
        expect(value).toEqual(copy);
    });
});

describe('reading a card cast', () => {
    const duo = card('Duo.png', {
        version: 1,
        members: [
            { name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav', 'Architect'] },
            { name: 'Alhaitham', avatar: 'Duo.png', aliases: ['Scribe', 'kav'] },
            { name: 'kaveh' },
        ],
    });

    it('getCharacterCast returns clean members and drops self links', () => {
        expect(getCharacterCast(duo)).toEqual([
            { name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav', 'Architect'] },
            { name: 'Alhaitham', avatar: null, aliases: ['Scribe', 'kav'] },
        ]);
    });

    it('returns empty lists for cards without a usable cast', () => {
        for (const value of [null, undefined, {}, { data: {} }, card('a.png', { version: 2, members: [{ name: 'Kaveh' }] }), card('a.png', 'cast')]) {
            expect(getCharacterCast(value)).toEqual([]);
            expect(getCastNames(value)).toEqual([]);
            expect(getCastLookupNames(value)).toEqual([]);
        }
    });

    it('getCastNames lists written names only', () => {
        expect(getCastNames(duo)).toEqual(['Kaveh', 'Alhaitham']);
    });

    it('getCastMemberLookupNames lists the name then aliases', () => {
        expect(getCastMemberLookupNames({ name: ' Kaveh ', aliases: ['Kav', 'kaveh'] })).toEqual(['Kaveh', 'Kav']);
        expect(getCastMemberLookupNames({ name: 'Cyno' })).toEqual(['Cyno']);
        expect(getCastMemberLookupNames({ name: '' })).toEqual([]);
        expect(getCastMemberLookupNames(null)).toEqual([]);
    });

    it('getCastLookupNames lists every name and alias once, ignoring case', () => {
        expect(getCastLookupNames(duo)).toEqual(['Kaveh', 'Kav', 'Architect', 'Alhaitham', 'Scribe']);
    });
});

describe('resolveCastMember', () => {
    const library = [
        solo('Kaveh.png', 'Kaveh'),
        solo('Haitham.png', 'Alhaitham | Scribe', 'Alhaitham'),
        solo('Cyno-1.png', 'Cyno'),
        solo('Cyno-2.png', 'cyno'),
    ];

    it('prefers the exact linked file', () => {
        expect(resolveCastMember({ name: 'Somebody', avatar: 'Kaveh.png' }, library)).toBe(library[0]);
    });

    it('falls back to the only card with that Display name or Character name, ignoring case', () => {
        expect(resolveCastMember({ name: 'kaveh', avatar: 'Missing.png' }, library)).toBe(library[0]);
        expect(resolveCastMember({ name: 'ALHAITHAM' }, library)).toBe(library[1]);
        expect(resolveCastMember({ name: 'alhaitham | scribe' }, library)).toBe(library[1]);
    });

    it('does not compare file names case-insensitively', () => {
        expect(resolveCastMember({ name: 'Nobody', avatar: 'kaveh.png' }, library)).toBeNull();
    });

    it('returns null when nothing or several cards match', () => {
        expect(resolveCastMember({ name: 'Cyno' }, library)).toBeNull();
        expect(resolveCastMember({ name: 'Tighnari' }, library)).toBeNull();
        expect(resolveCastMember({ name: '' }, library)).toBeNull();
        expect(resolveCastMember({ name: 'Kaveh' }, null)).toBeNull();
        expect(resolveCastMember(null, library)).toBeNull();
    });
});

describe('relinkCastAvatar', () => {
    const value = {
        version: 1,
        members: [
            { name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav'] },
            { name: 'Alhaitham', avatar: 'Haitham.png' },
        ],
    };

    it('moves only the link and keeps names and aliases', () => {
        expect(relinkCastAvatar(value, 'Kaveh.png', 'Kaveh Renamed.png')).toEqual({
            version: 1,
            members: [
                { name: 'Kaveh', avatar: 'Kaveh Renamed.png', aliases: ['Kav'] },
                { name: 'Alhaitham', avatar: 'Haitham.png' },
            ],
        });
        expect(value.members[0].avatar).toBe('Kaveh.png');
    });

    it('returns null when nothing links to the old file or the input is unusable', () => {
        expect(relinkCastAvatar(value, 'Other.png', 'New.png')).toBeNull();
        expect(relinkCastAvatar(value, 'kaveh.png', 'New.png')).toBeNull();
        expect(relinkCastAvatar(value, 'Kaveh.png', 'Kaveh.png')).toBeNull();
        expect(relinkCastAvatar(value, '', 'New.png')).toBeNull();
        expect(relinkCastAvatar(value, 'Kaveh.png', null)).toBeNull();
        expect(relinkCastAvatar({ ...value, version: 2 }, 'Kaveh.png', 'New.png')).toBeNull();
        expect(relinkCastAvatar(undefined, 'Kaveh.png', 'New.png')).toBeNull();
    });
});

describe('findCastMember', () => {
    const duo = card('Duo.png', {
        version: 1,
        members: [
            { name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav', 'Light of Kshahrewar'] },
            { name: 'Alhaitham', avatar: 'Haitham.png', aliases: ['Scribe', 'Acting Sage'] },
            { name: 'Tighnari', avatar: null, aliases: ['Sage', 'Ranger'] },
            { name: 'Collei', avatar: null, aliases: ['Ranger'] },
        ],
    });
    const library = [
        duo,
        solo('Kaveh.png', 'Kaveh the Architect', 'Mehrak Keeper'),
        solo('Haitham.png', 'Al-Haitham (Akademiya)', 'Haitham'),
    ];

    it('matches a member name exactly, ignoring case and spaces around it', () => {
        expect(findCastMember(duo, '  kaveh ').name).toBe('Kaveh');
        expect(findCastMember(duo, 'TIGHNARI').name).toBe('Tighnari');
    });

    it('matches a unique alias', () => {
        expect(findCastMember(duo, 'kav').name).toBe('Kaveh');
        expect(findCastMember(duo, 'scribe').name).toBe('Alhaitham');
    });

    it('treats an alias shared by several members as no match', () => {
        expect(findCastMember(duo, 'Ranger')).toBeNull();
    });

    it('matches a linked solo card Display name or Character name when the library is given', () => {
        expect(findCastMember(duo, 'mehrak keeper', library).name).toBe('Kaveh');
        expect(findCastMember(duo, 'Al-Haitham (Akademiya)', library).name).toBe('Alhaitham');
        expect(findCastMember(duo, 'haitham', library).name).toBe('Alhaitham');
        expect(findCastMember(duo, 'Mehrak Keeper')).toBeNull();
    });

    it('never treats the card itself as a linked solo card', () => {
        const selfNamed = card('Self.png', { version: 1, members: [{ name: 'Kaveh' }, { name: 'Alhaitham' }] }, { name: 'Kaveh', data: { nickname: 'Archie' } });
        expect(findCastMember(selfNamed, 'Archie', [selfNamed, { ...selfNamed }])).toBeNull();
        const other = { ...solo('Kaveh.png', 'Kaveh', 'Archie') };
        expect(findCastMember(selfNamed, 'Archie', [selfNamed, other]).name).toBe('Kaveh');
    });

    it('falls back to a unique whole-word match', () => {
        expect(findCastMember(duo, 'Kshahrewar').name).toBe('Kaveh');
        expect(findCastMember(duo, 'architect', library).name).toBe('Kaveh');
        expect(findCastMember(duo, 'Akademiya', library)).toBeNull();
    });

    it('does not match parts of words', () => {
        expect(findCastMember(duo, 'Kav e')).toBeNull();
        expect(findCastMember(duo, 'Tigh')).toBeNull();
    });

    it('prefers an exact alias over a whole-word match in another member', () => {
        expect(findCastMember(duo, 'sage').name).toBe('Tighnari');
    });

    it('treats a whole-word match across several members as no match', () => {
        expect(findCastMember(card('X.png', { version: 1, members: [{ name: 'Red Fox' }, { name: 'Red Cat' }] }), 'Red')).toBeNull();
    });

    it('returns null for empty input or a card without a cast', () => {
        expect(findCastMember(duo, '')).toBeNull();
        expect(findCastMember(duo, '   ')).toBeNull();
        expect(findCastMember(duo, null)).toBeNull();
        expect(findCastMember(solo('a.png', 'Kaveh'), 'Kaveh')).toBeNull();
        expect(findCastMember(null, 'Kaveh')).toBeNull();
    });
});

describe('suggestCastFromName', () => {
    it('splits on &, +, / and the word and', () => {
        expect(suggestCastFromName('Kaveh & Alhaitham')).toEqual(['Kaveh', 'Alhaitham']);
        expect(suggestCastFromName('Kaveh+Alhaitham')).toEqual(['Kaveh', 'Alhaitham']);
        expect(suggestCastFromName('Kaveh / Alhaitham / Tighnari')).toEqual(['Kaveh', 'Alhaitham', 'Tighnari']);
        expect(suggestCastFromName('Kaveh AND Alhaitham')).toEqual(['Kaveh', 'Alhaitham']);
    });

    it('does not split inside words', () => {
        expect(suggestCastFromName('Brandon')).toEqual([]);
        expect(suggestCastFromName('Andrew and Sandra')).toEqual(['Andrew', 'Sandra']);
    });

    it('drops blanks and case-insensitive repeats and caps the list at 8', () => {
        expect(suggestCastFromName('Kaveh & & kaveh & Alhaitham')).toEqual(['Kaveh', 'Alhaitham']);
        expect(suggestCastFromName(Array.from({ length: 10 }, (_, index) => `M${index}`).join(' & '))).toHaveLength(8);
    });

    it('suggests nothing for a single name or a non-string', () => {
        expect(suggestCastFromName('Kaveh')).toEqual([]);
        expect(suggestCastFromName('Kaveh & kaveh')).toEqual([]);
        expect(suggestCastFromName('')).toEqual([]);
        expect(suggestCastFromName(null)).toEqual([]);
    });
});

describe('repairing cast links after a rename', () => {
    function relinkRuntime(characters, writeExtensionField) {
        const source = fs.readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');
        const start = source.indexOf('\nasync function relinkCastMembers(') + 1;
        const end = source.indexOf('\n}\n', start) + 3;
        expect(start).toBeGreaterThan(0);
        const warnings = [];
        const ctx = {
            characters,
            CHARACTER_CAST_EXTENSION_KEY,
            relinkCastAvatar,
            writeExtensionField,
            console: { warn: (...args) => warnings.push(args) },
            relinkCastMembers: null,
        };
        vm.runInNewContext(`${source.slice(start, end)}\nthis.relinkCastMembers = relinkCastMembers;`, ctx);
        return { ctx, warnings };
    }

    it('writes only casts that link the old file, keeping names and aliases', async () => {
        const characters = [
            solo('Kaveh New.png', 'Kaveh'),
            card('Duo.png', { version: 1, members: [{ name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav'] }, { name: 'Alhaitham', avatar: 'Haitham.png' }] }),
            card('Trio.png', { version: 1, members: [{ name: 'Tighnari', avatar: null }, { name: 'Collei', avatar: 'Collei.png' }] }),
            card('Future.png', { version: 2, members: [{ name: 'Kaveh', avatar: 'Kaveh.png' }] }),
        ];
        const writes = [];
        const { ctx, warnings } = relinkRuntime(characters, async (chid, key, value) => {
            writes.push([chid, key, value]);
        });

        await ctx.relinkCastMembers('Kaveh.png', 'Kaveh New.png');

        expect(writes).toEqual([[1, 'neconyan_cast', {
            version: 1,
            members: [
                { name: 'Kaveh', avatar: 'Kaveh New.png', aliases: ['Kav'] },
                { name: 'Alhaitham', avatar: 'Haitham.png' },
            ],
        }]]);
        expect(warnings).toEqual([]);
    });

    it('keeps going and never throws when one write fails', async () => {
        const characters = [
            card('A.png', { version: 1, members: [{ name: 'Kaveh', avatar: 'Kaveh.png' }] }),
            card('B.png', { version: 1, members: [{ name: 'Kaveh', avatar: 'Kaveh.png' }] }),
        ];
        const writes = [];
        const { ctx, warnings } = relinkRuntime(characters, async chid => {
            if (chid === 0) {
                throw new Error('offline');
            }
            writes.push(chid);
        });

        await expect(ctx.relinkCastMembers('Kaveh.png', 'Kaveh New.png')).resolves.toBeUndefined();
        expect(writes).toEqual([1]);
        expect(warnings).toHaveLength(1);
    });

    it('is called by renameCharacter right after group members are repaired', () => {
        const source = fs.readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');
        const body = source.slice(source.indexOf('export async function renameCharacter('), source.indexOf('\nexport function saveChatDebounced('));
        expect(body).toMatch(/await renameGroupMember\(oldAvatar, newAvatar,[^\n]*\n\s*await relinkCastMembers\(oldAvatar, newAvatar\);/);
    });
});
