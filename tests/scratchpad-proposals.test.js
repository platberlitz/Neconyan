import { describe, expect, test } from '@jest/globals';
import {
    describeChange,
    formatEntry,
    formatField,
    normaliseChange,
    normaliseDraftVocabulary,
    parseEntry,
    parseField,
    splitReply,
} from '../public/scripts/scratchpad/proposals.js';

const fence = value => `\`\`\`scratchpad-change\n${JSON.stringify(value)}\n\`\`\``;

describe('Scratchpad reply parsing', () => {
    test('new personas and Scenario Notes have separate creation targets and discard supplied identities', () => {
        const persona = normaliseChange({ type: 'persona', action: 'create', name: ' Rowan ', description: '{{user}} sails.', avatar: 'User.png', id: 'existing', activeAppendices: { chat: 'au' } });
        expect(persona).toEqual({ type: 'persona', action: 'create', name: 'Rowan', description: '{{user}} sails.', title: '', reason: '' });
        expect(describeChange(persona)).toBe('Create persona \'Rowan\'');
        const note = normaliseChange({ type: 'persona-note', action: 'create', persona: 'Kris', name: 'Voyage', description: '{{user}} sails.', noteId: 'au', title: 'Discard', avatar: '/user/images/old.png' });
        expect(note).toEqual({ type: 'persona-note', action: 'create', persona: 'Kris', name: 'Voyage', description: '{{user}} sails.', reason: '' });
        expect(describeChange(note)).toBe('Create Scenario Note \'Voyage\' for Kris');
        for (const extra of [{ name: '' }, { name: 'x'.repeat(201) }, { description: {} }, { title: 123 }]) {
            expect(() => normaliseChange({ ...persona, ...extra })).toThrow();
        }
        expect(() => normaliseChange({ ...note, persona: '' })).toThrow();
        expect(splitReply(fence(persona))[0]).toMatchObject({ error: '', change: persona });
    });
    test('keeps persona, Scenario Note and avatar targets distinct', () => {
        const persona = normaliseChange({ type: 'persona', persona: 'Kris', field: 'description', value: '{{user}} is a traveller.' });
        expect(persona).toMatchObject({ type: 'persona', persona: 'Kris', value: '{{user}} is a traveller.' });
        const note = normaliseChange({ type: 'persona-note', persona: 'Kris', noteId: 'harbour', field: 'name', value: '  At sea  ' });
        expect(note).toMatchObject({ noteId: 'harbour', value: 'At sea' });
        expect(describeChange(note)).toContain('Scenario Note');
        expect(describeChange(normaliseChange({ type: 'image', action: 'generate', target: 'persona-avatar', persona: 'Kris', prompt: 'A portrait.' }))).toBe('New persona avatar for Kris');
        for (const extra of [{ noteId: '' }, { field: 'title' }, { action: 'delete' }]) {
            expect(() => normaliseChange({ ...note, ...extra })).toThrow();
        }
        expect(() => normaliseChange({ type: 'image', action: 'generate', target: 'persona-avatar', persona: 'Kris', character: 'Nova', prompt: 'A portrait.' })).toThrow();
    });
    test.each(['alternateGreetings', 'alternate_greetings'])('recovers nested creation fields from a fenced draft with %s', key => {
        const parts = splitReply(fence({ type: 'character', action: 'create', character: { name: 'New Nova',
            characterNote: '  Keep this note.\n', [key]: ['  Keep this greeting.\n'] } }));
        expect(parts[0]).toMatchObject({ error: '', change: { type: 'character', action: 'create', character: { name: 'New Nova' },
            characterNote: '  Keep this note.\n', alternateGreetings: ['  Keep this greeting.\n'], avatarPrompt: '' } });
        expect(Object.keys(parts[0].change.character)).toEqual(['name']);
    });

    test.each([
        { characterNote: 'Different note.' },
        { alternateGreetings: ['Different greeting.'] },
        { alternate_greetings: ['Different greeting.'] },
        { characterNote: 42 },
        { avatarPrompt: 'A paid portrait.' },
    ])('keeps malformed fenced creations unavailable for review: %j', extra => {
        const [part] = splitReply(fence({ type: 'character', action: 'create', character: { name: 'New Nova', ...extra },
            characterNote: 'Canonical note.', alternateGreetings: ['Canonical greeting.'] }));
        expect(part.change).toBeNull();
        expect(part.error).not.toBe('');
    });

    test('accepts image and avatar suggestions while removing model URLs, credentials and settings', () => {
        expect(normaliseChange({ type: 'image', action: 'generate', target: 'image', prompt: '  An observatory. ', url: 'https://bad.invalid/pic.png', settings: { key: 'secret' } }))
            .toEqual({ type: 'image', action: 'generate', target: 'image', prompt: 'An observatory.', negative: '', reason: '' });
        const avatar = normaliseChange({ type: 'image', action: 'generate', target: 'avatar', character: 'Nova', prompt: 'Portrait.', negative: 'words' });
        expect(describeChange(avatar)).toBe('New avatar for Nova');
        expect(describeChange({ ...avatar, target: 'image' })).toBe('Generate an image');
    });
    test.each([{ prompt: '' }, { prompt: ' ' }, { prompt: 'x'.repeat(10001) }, { negative: [] }, { negative: 'x'.repeat(10001) },
        { action: 'save' }, { target: 'url' }, { target: 'avatar' }, { character: [] }])('rejects malformed image suggestions: %j', extra => {
        expect(() => normaliseChange({ type: 'image', action: 'generate', target: 'image', prompt: 'A scene.', ...extra })).toThrow();
    });
    test('image edits use bounded message selectors, never supplied paths', () => {
        const change = { type: 'image', action: 'edit', target: 'image', prompt: 'Make the roof blue.', source: { messageId: 'earlier-reply', kind: 'generated', index: 0 } };
        expect(normaliseChange({ ...change, source: { ...change.source, url: '/private.png' } })).toEqual({ ...change, negative: '', reason: '' });
        expect(describeChange(normaliseChange(change))).toBe('Edit an image');
        for (const source of [undefined, 'https://example.com/image.png', { ...change.source, messageId: '../private' }, { ...change.source, index: -1 },
            { ...change.source, index: 24 }, { ...change.source, kind: 'url' }, { ...change.source, kind: 'attachment', index: 8 }]) {
            expect(() => normaliseChange({ ...change, source })).toThrow();
        }
        expect(() => normaliseChange({ ...change, action: 'generate' })).toThrow();
    });
    test.each([
        { target: 'avatar', character: 'Nova' },
        { target: 'persona-avatar', persona: 'Kris' },
        { target: 'persona-note-avatar', persona: 'Kris', noteId: 'harbour' },
    ])('image edits retain the exact $target replacement destination', destination => {
        const change = { type: 'image', action: 'edit', ...destination, prompt: 'Repair the ears.',
            source: { messageId: 'earlier-reply', kind: 'generated', index: 2 } };
        expect(normaliseChange(change)).toEqual({ ...change, negative: '', reason: '' });
    });
    test('keeps stable indexed mixed proposals and caps suggestions at 24', () => {
        const reply = Array.from({ length: 27 }, (_, index) => fence(index % 2 ? { type: 'character', action: 'create', character: { name: 'Nova' } }
            : { type: 'image', action: 'generate', target: 'image', prompt: `Scene ${index}` })).join('\n');
        const parts = splitReply(reply);
        const changes = parts.filter(part => part.type === 'change');
        expect(changes).toHaveLength(24);
        expect(changes.map(part => part.index)).toEqual(Array.from({ length: 24 }, (_, index) => index));
        expect(changes.every(part => part.change)).toBe(true);
        const prose = parts.filter(part => part.type === 'text').map(part => part.text).join('');
        expect(prose).toContain(fence({ type: 'image', action: 'generate', target: 'image', prompt: 'Scene 26' }));
    });
    test('keeps text and changes in reply order', () => {
        const reply = [
            'Here is an idea.',
            fence({ type: 'lorebook', action: 'add', book: 'Harbour', title: 'Old lighthouse', keys: ['lighthouse'], content: 'It still turns at night.', reason: 'Mentioned twice' }),
            'And one more thing.',
            fence({ type: 'chat', action: 'hide', message: '#4' }),
        ].join('\n');
        const parts = splitReply(reply);
        expect(parts.map(part => part.type)).toEqual(['text', 'change', 'text', 'change']);
        expect(parts[1]).toMatchObject({ index: 0, error: '', change: { type: 'lorebook', action: 'add', book: 'Harbour', keys: ['lighthouse'], constant: false } });
        expect(parts[3]).toMatchObject({ index: 1, change: { type: 'chat', action: 'hide', message: 4 } });
    });

    test('reports broken changes without hiding the rest of the reply', () => {
        const parts = splitReply('Before\n```scratchpad-change\n{not json\n```\nAfter\n' + fence({ type: 'chat', action: 'edit', message: 2 }));
        expect(parts[1]).toMatchObject({ type: 'change', change: null, error: 'This change could not be read.' });
        expect(parts[3]).toMatchObject({ type: 'change', change: null, error: 'This message rewrite has no text.' });
        expect(parts[0].text).toContain('Before');
        expect(parts[2].text).toContain('After');
    });

    test.each([
        ['keys', 'ok,' + 'x'.repeat(501), { kind: 'keyword-length', field: 'keys', limit: 500 }, 'Each keyword in Lorebook keys must be 500 characters or fewer.'],
        ['keysecondary', ['x'.repeat(501)], { kind: 'keyword-length', field: 'keysecondary', limit: 500 }, 'Each keyword in Lorebook keysecondary must be 500 characters or fewer.'],
        ['outletName', 4, { kind: 'outletName-length', limit: 120 }, 'Lorebook outletName must be text up to 120 characters.'],
        ['group', 5, { kind: 'group-length', limit: 300 }, 'Lorebook group must be text up to 300 characters.'],
    ])('retains canonical validation and raw %s input when a display formatter is supplied', (field, value, expected, error) => {
        const input = { type: 'lorebook', action: 'edit', book: 'Sample', uid: 0, [field]: value };
        const raw = JSON.stringify(input);
        const part = { type: 'change', index: 0, change: null, error, raw };
        expect(() => normaliseChange(input)).toThrow(error);
        expect(splitReply(fence(input))).toEqual([part]);
        const display = splitReply(fence(input), caption => {
            expect(caption).toEqual(expected);
            return 'Display only';
        });
        expect(display).toEqual([{ ...part, error: 'Display only', localizedError: true }]);
    });

    test('rejects a new keyword over the limit with the existing message and caption', () => {
        const edited = key => `Title: Harbour\nKeys: ${key}\nAlways active: no\n\nBody`;
        const fallback = { title: 'Harbour', keys: ['flower'], constant: false };
        let caption;
        try { parseEntry(edited('x'.repeat(501)), fallback); } catch (error) { caption = error.caption; }
        expect(caption).toEqual({ kind: 'keyword-length', field: 'keys', limit: 500 });
        expect(() => parseEntry(edited('x'.repeat(501)), fallback))
            .toThrow('Each keyword in Lorebook keys must be 500 characters or fewer.');
    });

    test('accepts a new keyword at the limit', () => {
        const fallback = { title: 'Harbour', keys: ['flower'], constant: false };
        expect(parseEntry(`Title: Harbour\nKeys: ${'x'.repeat(500)}\nAlways active: no\n\nBody`, fallback).keys)
            .toEqual(['x'.repeat(500)]);
    });

    test('renames a keyword beside an unchanged over-long keyword', () => {
        const long = 'y'.repeat(600);
        const fallback = { title: 'Harbour', keys: ['pier', long], constant: false };
        expect(parseEntry(`Title: Harbour\nKeys: dock, ${long}\nAlways active: no\n\nBody`, fallback).keys)
            .toEqual(['dock', long]);
    });

    test('accepts reordered keywords beside an over-long one', () => {
        const long = 'y'.repeat(600);
        const fallback = { title: 'Harbour', keys: ['pier', long], constant: false };
        expect(parseEntry(`Title: Harbour\nKeys: ${long}, pier\nAlways active: no\n\nBody`, fallback).keys)
            .toEqual([long, 'pier']);
    });

    test('refuses a second copy of an over-long keyword', () => {
        const long = 'y'.repeat(600);
        const fallback = { title: 'Harbour', keys: ['pier', long], constant: false };
        expect(() => parseEntry(`Title: Harbour\nKeys: ${long}, ${long}\nAlways active: no\n\nBody`, fallback))
            .toThrow('Each keyword in Lorebook keys must be 500 characters or fewer.');
    });

    test('renames a keyword beside a stored over-long keyword with a stray space', () => {
        const long = `${'y'.repeat(600)} `;
        const fallback = { title: 'Harbour', keys: ['pier', long], constant: false };
        const parsed = parseEntry(`Title: Harbour\nKeys: dock, ${'y'.repeat(600)}\nAlways active: no\n\nBody`, fallback);
        expect(parsed.keys).toEqual(['dock', long]);
        expect(parsed.keys[1]).toBe(long);
    });

    test('lets an edited line shrink below a stored list over 200', () => {
        const stored = Array.from({ length: 205 }, (_, index) => `s${index}`);
        const proposal = stored.slice(0, 200);
        const fallback = { title: 'Harbour', keys: proposal, constant: false };
        const parsed = parseEntry(`Title: Harbour\nKeys: ${[...proposal, 'restored'].join(', ')}\nAlways active: no\n\nBody`, fallback, 205);
        expect(parsed.keys).toHaveLength(201);
        expect(parsed.keys[200]).toBe('restored');
    });

    test('rejects an over-long keyword the editor changed', () => {
        const fallback = { title: 'Harbour', keys: ['pier', 'y'.repeat(600)], constant: false };
        expect(() => parseEntry(`Title: Harbour\nKeys: pier, ${'y'.repeat(601)}\nAlways active: no\n\nBody`, fallback))
            .toThrow('Each keyword in Lorebook keys must be 500 characters or fewer.');
    });

    test('preserves an over-long keyword on a body-only edit', () => {
        const long = 'y'.repeat(600);
        const fallback = { title: 'Harbour', keys: [long], constant: false };
        expect(parseEntry(`Title: Harbour\nKeys: ${long}\nAlways active: no\n\nA new body.`, fallback).keys).toEqual([long]);
    });

    test('keeps 200 keywords including an untouched regex keyword', () => {
        const stored = [...Array.from({ length: 199 }, (_, index) => `k${index}`), '/fog{1,3}/'];
        const fallback = { title: 'Harbour', keys: stored, constant: false };
        const parsed = parseEntry(`Title: Harbour\nKeys: ${stored.join(', ')}\nAlways active: no\n\nBody`, fallback);
        expect(parsed.keys).toHaveLength(200);
        expect(parsed.keys[199]).toBe('/fog{1,3}/');
    });

    test('keeps a regex keyword intact when another keyword is renamed', () => {
        const stored = [...Array.from({ length: 199 }, (_, index) => `k${index}`), '/fog{1,3}/'];
        const fallback = { title: 'Harbour', keys: stored, constant: false };
        const parsed = parseEntry(`Title: Harbour\nKeys: renamed, ${stored.slice(1).join(', ')}\nAlways active: no\n\nBody`, fallback);
        expect(parsed.keys).toHaveLength(200);
        expect(parsed.keys[0]).toBe('renamed');
        expect(parsed.keys[199]).toBe('/fog{1,3}/');
    });

    test('keeps a regex keyword containing commas whole', () => {
        const fallback = { title: 'Harbour', keys: ['flower'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /a,b/g, plain\nAlways active: no\n\nBody', fallback).keys)
            .toEqual(['/a,b/g', 'plain']);
    });

    test('splits two comma-bearing regex keywords', () => {
        const fallback = { title: 'Harbour', keys: ['flower'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /a,b/g,/c,d/g\nAlways active: no\n\nBody', fallback).keys)
            .toEqual(['/a,b/g', '/c,d/g']);
    });

    test('treats a slash in a plain keyword as ordinary', () => {
        const fallback = { title: 'Harbour', keys: ['flower'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: x/y, /a,b/g\nAlways active: no\n\nBody', fallback).keys)
            .toEqual(['x/y', '/a,b/g']);
    });

    test('splits plain keywords that contain slashes but no regex delimiters', () => {
        const fallback = { title: 'Harbour', keys: ['flower'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: and/or, x, y\nAlways active: no\n\nBody', fallback).keys)
            .toEqual(['and/or', 'x', 'y']);
    });

    test('keeps two stored slash literals apart when another keyword is renamed', () => {
        const fallback = { title: 'Harbour', keys: ['/me', '/gm', 'pier'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /me, /gm, dock\nAlways active: no\n\nBody', fallback, 3).keys)
            .toEqual(['/me', '/gm', 'dock']);
    });

    test('keeps stored slash literals apart when a keyword is added to a proposed line', () => {
        const fallback = { title: 'Harbour', keys: ['/me', '/gm'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /me, /gm, dock\nAlways active: no\n\nBody', fallback).keys)
            .toEqual(['/me', '/gm', 'dock']);
    });

    test('keeps stored slash literals apart when the line is reordered', () => {
        const fallback = { title: 'Harbour', keys: ['pier', '/me', '/gm'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /me, /gm, pier\nAlways active: no\n\nBody', fallback, 3).keys)
            .toEqual(['/me', '/gm', 'pier']);
    });

    test('keeps stored slash literals apart with a new keyword typed between them', () => {
        const fallback = { title: 'Harbour', keys: ['/me', '/gm'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /me, x, /gm\nAlways active: no\n\nBody', fallback).keys)
            .toEqual(['/me', 'x', '/gm']);
    });

    test('keeps a stored slash literal apart from new slash text typed before it', () => {
        const fallback = { title: 'Harbour', keys: ['/im', 'pier'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /me, /im, dock\nAlways active: no\n\nBody', fallback, 3).keys)
            .toEqual(['/me', '/im', 'dock']);
    });

    test('counts a keyword a merged line hid', () => {
        const stored = ['/me', '/gm', ...Array.from({ length: 199 }, (_, index) => `k${index}`)];
        const fallback = { title: 'Harbour', keys: stored, constant: false };
        expect(() => parseEntry(`Title: Harbour\nKeys: ${[...stored, 'more'].join(', ')}\nAlways active: no\n\nBody`, fallback, 201))
            .toThrow('Lorebook keys cannot have more than 200 items.');
    });

    test('splits a stored plain keyword that contains a comma on an edited line (known limit)', () => {
        const fallback = { title: 'Harbour', keys: ['Smith, John', 'pier'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: Smith, John, dock\nAlways active: no\n\nBody', fallback, 2).keys)
            .toEqual(['Smith', 'John', 'dock']);
    });

    test('reads a stored slash literal changed into a regex as that regex', () => {
        const fallback = { title: 'Harbour', keys: ['/me'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /me/g\nAlways active: no\n\nBody', fallback, 1).keys).toEqual(['/me/g']);
    });

    test('keeps a stored regex whole beside new slash text', () => {
        const fallback = { title: 'Harbour', keys: ['/a,b/g', 'pier'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /a,b/g, /x, dock\nAlways active: no\n\nBody', fallback, 2).keys)
            .toEqual(['/a,b/g', '/x', 'dock']);
    });

    test('reads a new comma regex typed before a stored keyword as one regex', () => {
        const fallback = { title: 'Harbour', keys: ['pier'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /fog{1,3}/, pier\nAlways active: no\n\nBody', fallback, 1).keys)
            .toEqual(['/fog{1,3}/', 'pier']);
    });

    test('reads a new regex that lists a stored keyword inside it as one regex', () => {
        const fallback = { title: 'Harbour', keys: ['pier'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /fog, pier, mist/i\nAlways active: no\n\nBody', fallback, 1).keys)
            .toEqual(['/fog, pier, mist/i']);
    });

    test('keeps the stored spelling of a slash literal with a stray space beside a renamed keyword', () => {
        const fallback = { title: 'Harbour', keys: ['/gm ', 'pier'], constant: false };
        expect(parseEntry('Title: Harbour\nKeys: /gm, dock\nAlways active: no\n\nBody', fallback, 2).keys)
            .toEqual(['/gm ', 'dock']);
    });

    test('rejects 201 new keywords with the count message', () => {
        const fallback = { title: 'Harbour', keys: ['flower'], constant: false };
        const keys = Array.from({ length: 201 }, (_, index) => `k${index}`).join(', ');
        expect(() => parseEntry(`Title: Harbour\nKeys: ${keys}\nAlways active: no\n\nBody`, fallback))
            .toThrow('Lorebook keys cannot have more than 200 items.');
    });

    test('lets a stored list over 200 shrink or be renamed but not grow', () => {
        const stored = Array.from({ length: 201 }, (_, index) => `k${index}`);
        const fallback = { title: 'Harbour', keys: stored, constant: false };
        const renamed = parseEntry(`Title: Harbour\nKeys: ${['renamed', ...stored.slice(1)].join(', ')}\nAlways active: no\n\nBody`, fallback, 201);
        expect(renamed.keys).toHaveLength(201);
        expect(renamed.keys[0]).toBe('renamed');
        expect(() => parseEntry(`Title: Harbour\nKeys: ${[...stored, 'more'].join(', ')}\nAlways active: no\n\nBody`, fallback, 201))
            .toThrow('Lorebook keys cannot have more than 200 items.');
    });

    test('a reply without changes stays one text part', () => {
        expect(splitReply('Just talk.')).toEqual([{ type: 'text', text: 'Just talk.' }]);
        expect(splitReply('')).toEqual([]);
    });

    test('accepts every supported change shape', () => {
        expect(normaliseChange({ type: 'lorebook', action: 'edit', book: 'B', uid: '7', keys: 'a, b' })).toEqual({ type: 'lorebook', action: 'edit', book: 'B', uid: 7, keys: ['a', 'b'], reason: '' });
        expect(normaliseChange({ type: 'lorebook', action: 'delete', book: 'B', uid: 0 })).toMatchObject({ action: 'delete', uid: 0 });
        expect(normaliseChange({ type: 'character', character: 'Ayla', field: 'alternate_greetings', value: ['Hi', ' ', 'Hello'] })).toMatchObject({ value: ['Hi', 'Hello'] });
        expect(normaliseChange({ type: 'character', character: 'Ayla', field: 'tags', value: 'sea, storm' })).toMatchObject({ value: ['sea', 'storm'] });
        expect(normaliseChange({ type: 'character', character: 'Ayla', field: 'first_mes', value: 'Hello.' })).toMatchObject({ field: 'first_mes', value: 'Hello.' });
        expect(normaliseChange({ type: 'chat', action: 'insert', after: 3, speaker: 'user', text: 'Wait.' })).toMatchObject({ after: 3, speaker: 'user', name: '' });
        expect(normaliseChange({ type: 'chat', action: 'insert', after: 3, speaker: 'narrator', text: 'Rain.' })).toMatchObject({ speaker: 'character' });
    });

    test('keeps comma-bearing regex keywords whole in comma-separated string proposals on add and edit', () => {
        const add = normaliseChange({ type: 'lorebook', action: 'add', book: 'Harbour', title: 'Fog', keys: '/fog{1,3}/, pier', content: 'Mist rolls in.' });
        expect(add.keys).toEqual(['/fog{1,3}/', 'pier']);
        const edit = normaliseChange({ type: 'lorebook', action: 'edit', book: 'Harbour', uid: 0, keys: '/fog{1,3}/, pier' });
        expect(edit.keys).toEqual(['/fog{1,3}/', 'pier']);
        const [part] = splitReply(fence({ type: 'lorebook', action: 'add', book: 'Harbour', title: 'Fog', keys: '/fog{1,3}/, pier', content: 'Mist rolls in.' }));
        expect(part).toMatchObject({ error: '', change: { keys: ['/fog{1,3}/', 'pier'] } });
    });

    test('splits adjacent comma-bearing regexes, escaped slashes and character classes in proposed key strings', () => {
        const keysOf = value => normaliseChange({ type: 'lorebook', action: 'add', book: 'Harbour', content: 'Body', keys: value }).keys;
        expect(keysOf('/a,b/g, /c,d/g')).toEqual(['/a,b/g', '/c,d/g']);
        expect(keysOf('/a,b/g,/c,d/g')).toEqual(['/a,b/g', '/c,d/g']);
        expect(keysOf('/a\\/b,c/i, pier')).toEqual(['/a\\/b,c/i', 'pier']);
        expect(keysOf('/a\\\\\\/,b/, pier')).toEqual(['/a\\\\\\/,b/', 'pier']);
        expect(keysOf('x/y, /a,b/g')).toEqual(['x/y', '/a,b/g']);
        expect(keysOf('/[\\/,]/, /[,]/, /[a,b]{1,2}/g, pier')).toEqual(['/[\\/,]/', '/[,]/', '/[a,b]{1,2}/g', 'pier']);
        expect(keysOf(' , , /fog{1,3}/ , , pier , ')).toEqual(['/fog{1,3}/', 'pier']);
        expect(keysOf('\n /fog{1,3}/ \t,\n pier ')).toEqual(['/fog{1,3}/', 'pier']);
    });

    test('handles plain slashes, empty strings, arrays and unescaped character-class slashes consistently in proposals', () => {
        const keysOf = value => normaliseChange({ type: 'lorebook', action: 'add', book: 'Harbour', content: 'Body', keys: value }).keys;
        expect(keysOf('and/or, x, y')).toEqual(['and/or', 'x', 'y']);
        expect(keysOf('')).toEqual([]);
        expect(keysOf('   ')).toEqual([]);
        expect(keysOf(',,,')).toEqual([]);
        expect(keysOf(['/fog{1,3}/', '/me', '/gm', 'pier'])).toEqual(['/fog{1,3}/', '/me', '/gm', 'pier']);
        // World Info requires `/` to be escaped as `\/` even inside `[...]` (parseWorldInfoKeyRegex rejects unescaped `/`).
        expect(keysOf('/[/,]/, pier')).toEqual(['/[/', ']/', 'pier']);
        expect(normaliseChange({ type: 'lorebook', action: 'edit', book: 'Harbour', uid: 0, keysecondary: ['/fog{1,3}/', 'pier'] }).keysecondary)
            .toEqual(['/fog{1,3}/', 'pier']);
        expect(() => normaliseChange({ type: 'lorebook', action: 'edit', book: 'Harbour', uid: 0, keysecondary: '/fog{1,3}/, pier' }))
            .toThrow('Lorebook keysecondary must be a list of strings.');
    });

    test('applies the 200-key count limit and 500-char length limit after regex-aware splitting of proposed key strings', () => {
        const atLimit = [...Array.from({ length: 199 }, (_, index) => `k${index}`), '/fog{1,3}/'].join(', ');
        const parsed = normaliseChange({ type: 'lorebook', action: 'add', book: 'Harbour', content: 'Body', keys: atLimit });
        expect(parsed.keys).toHaveLength(200);
        expect(parsed.keys[199]).toBe('/fog{1,3}/');

        const overCount = [...Array.from({ length: 200 }, (_, index) => `k${index}`), '/fog{1,3}/'].join(', ');
        expect(() => normaliseChange({ type: 'lorebook', action: 'add', book: 'Harbour', content: 'Body', keys: overCount }))
            .toThrow('Lorebook keys cannot have more than 200 items.');

        const overLengthRegex = `/${'a'.repeat(250)},${'b'.repeat(250)}/i`;
        let caption;
        try { normaliseChange({ type: 'lorebook', action: 'add', book: 'Harbour', content: 'Body', keys: overLengthRegex }); } catch (error) { caption = error.caption; }
        expect(caption).toEqual({ kind: 'keyword-length', field: 'keys', limit: 500 });
        expect(() => normaliseChange({ type: 'lorebook', action: 'add', book: 'Harbour', content: 'Body', keys: overLengthRegex }))
            .toThrow('Each keyword in Lorebook keys must be 500 characters or fewer.');
    });

    test('keeps a proposed comma-string regex intact on both untouched and edited Review lines after M144', () => {
        const proposal = normaliseChange({ type: 'lorebook', action: 'add', book: 'Harbour', title: 'Fog', keys: '/fog{1,3}/, pier', content: 'Mist rolls in.' });
        const shown = formatEntry(proposal);
        expect(parseEntry(shown, proposal, 0).keys).toEqual(['/fog{1,3}/', 'pier']);
        expect(parseEntry(shown.replace('pier', 'dock'), proposal, 0).keys).toEqual(['/fog{1,3}/', 'dock']);
    });

    test('rejects changes that cannot be applied safely', () => {
        expect(() => normaliseChange([])).toThrow('not a JSON object');
        expect(() => normaliseChange({ type: 'lorebook', action: 'add', content: 'x' })).toThrow('which lorebook');
        expect(() => normaliseChange({ type: 'lorebook', action: 'add', book: 'B', content: ' ' })).toThrow('no content');
        expect(() => normaliseChange({ type: 'lorebook', action: 'edit', book: 'B', uid: 1 })).toThrow('does not change anything');
        expect(() => normaliseChange({ type: 'lorebook', action: 'edit', book: 'B', uid: -1, content: 'x' })).toThrow('which entry');
        expect(() => normaliseChange({ type: 'character', character: 'Ayla', field: 'avatar', value: 'x' })).toThrow('cannot change that character field');
        expect(() => normaliseChange({ type: 'character', field: 'description', value: 'x' })).toThrow('which character');
        expect(() => normaliseChange({ type: 'chat', action: 'delete', message: 'last' })).toThrow('which message');
        expect(() => normaliseChange({ type: 'chat', action: 'wipe', message: 1 })).toThrow('unknown action');
        expect(() => normaliseChange({ type: 'settings' })).toThrow('unknown type');
    });

    test('describes changes in plain words', () => {
        expect(describeChange({ type: 'lorebook', action: 'add', book: 'Harbour', title: 'Old lighthouse' })).toBe('New lorebook entry \'Old lighthouse\' in Harbour');
        expect(describeChange({ type: 'character', character: 'Ayla', field: 'mes_example' })).toBe('Change Ayla\'s example messages');
        expect(describeChange({ type: 'chat', action: 'unhide', message: 5 })).toBe('Show message #5 again');
        expect(describeChange({ type: 'chat', action: 'insert', after: 2 })).toBe('Add a message after #2');
    });

    test('accepts an Agent text change and refuses anything else about an Agent', () => {
        expect(normaliseChange({ type: 'agent', agent: ' a-1 ', name: ' Scene   Keeper ', field: 'prompt', value: 'Keep {{char}} calm.', reason: 'Shorter', enabled: true }))
            .toEqual({ type: 'agent', action: 'replace', agent: 'a-1', field: 'prompt', value: 'Keep {{char}} calm.', reason: 'Shorter', name: 'Scene Keeper' });
        expect(normaliseChange({ type: 'agent', action: 'edit', agent: 'a-1', field: 'name', value: '  New   name ' })).toMatchObject({ action: 'replace', value: 'New name' });
        expect(() => normaliseChange({ type: 'agent', action: 'delete', agent: 'a-1', field: 'prompt', value: 'x' })).toThrow('can only replace');
        expect(() => normaliseChange({ type: 'agent', field: 'prompt', value: 'x' })).toThrow('exact ID');
        expect(() => normaliseChange({ type: 'agent', agent: 'a-1', field: 'enabled', value: 'x' })).toThrow('name, description or prompt');
        expect(() => normaliseChange({ type: 'agent', agent: 'a-1', field: 'prompt' })).toThrow('no new text');
        expect(() => normaliseChange({ type: 'agent', agent: 'a-1', field: 'name', value: '  ' })).toThrow('needs a name');
        expect(describeChange({ type: 'agent', agent: 'a-1', name: 'Scene Keeper', field: 'prompt' })).toBe('Change Agent \'Scene Keeper\': prompt');
        expect(describeChange({ type: 'agent', agent: 'a-1', field: 'description' })).toBe('Change Agent \'a-1\': description');
    });

    test('accepts a dialogue colour change and refuses anything else about a colour table', () => {
        expect(normaliseChange({ type: 'dialogue-color', character: '  Nova   Vale ', value: ' #C0FFEE ', reason: 'Warmer', locked: true }))
            .toEqual({ type: 'dialogue-color', action: 'replace', character: 'Nova Vale', value: '#c0ffee', reason: 'Warmer' });
        expect(normaliseChange({ type: 'dialogue-color', action: 'edit', character: 'Nova', value: '#112233' })).toMatchObject({ action: 'replace' });
        expect(() => normaliseChange({ type: 'dialogue-color', action: 'delete', character: 'Nova', value: '#112233' })).toThrow('can only replace');
        expect(() => normaliseChange({ type: 'dialogue-color', character: ' ', value: '#112233' })).toThrow('exact name');
        for (const value of ['#fff', 'red', undefined]) {
            expect(() => normaliseChange({ type: 'dialogue-color', character: 'Nova', value })).toThrow('six hex digits');
        }
        expect(describeChange({ type: 'dialogue-color', character: 'Nova', value: '#112233' })).toBe('Change dialogue colour of \'Nova\'');
    });

    test('accepts a CSS snippet text change and refuses anything else about a snippet', () => {
        expect(normaliseChange({ type: 'css-snippet', snippet: ' tidy ', name: ' Tidy   up ', field: 'content', value: '.mes { color: red; }', reason: 'Calmer', isDisabled: true }))
            .toEqual({ type: 'css-snippet', action: 'replace', snippet: 'tidy', field: 'content', value: '.mes { color: red; }', reason: 'Calmer', name: 'Tidy up' });
        expect(normaliseChange({ type: 'css-snippet', action: 'edit', snippet: 'tidy', field: 'content', value: '' })).toMatchObject({ action: 'replace', value: '' });
        expect(normaliseChange({ type: 'css-snippet', snippet: 'tidy', field: 'name', value: '  Very   neat ' }).value).toBe('Very neat');
        expect(() => normaliseChange({ type: 'css-snippet', action: 'delete', snippet: 'tidy', field: 'content', value: 'x' })).toThrow('can only replace');
        expect(() => normaliseChange({ type: 'css-snippet', snippet: ' ', field: 'content', value: 'x' })).toThrow('exact ID');
        expect(() => normaliseChange({ type: 'css-snippet', snippet: 'tidy', field: 'isDisabled', value: 'x' })).toThrow('name or CSS');
        expect(() => normaliseChange({ type: 'css-snippet', snippet: 'tidy', field: 'content' })).toThrow('no new text');
        expect(() => normaliseChange({ type: 'css-snippet', snippet: 'tidy', field: 'name', value: '  ' })).toThrow('needs a name');
        expect(describeChange({ type: 'css-snippet', snippet: 'tidy', name: 'Tidy', field: 'content', value: 'x' })).toBe('Change CSS snippet \'Tidy\': content');
        expect(describeChange({ type: 'css-snippet', snippet: 'tidy', field: 'name', value: 'x' })).toBe('Change CSS snippet \'tidy\': name');
    });

    test('accepts a regex script text change and refuses anything else about a script', () => {
        expect(normaliseChange({ type: 'regex', script: ' tidy ', name: ' Tidy   up ', field: 'findRegex', value: '/colou?r/g', reason: 'Both spellings', disabled: true }))
            .toEqual({ type: 'regex', action: 'replace', script: 'tidy', field: 'findRegex', value: '/colou?r/g', reason: 'Both spellings', name: 'Tidy up' });
        expect(normaliseChange({ type: 'regex', action: 'edit', script: 'tidy', field: 'replaceString', value: '' })).toMatchObject({ action: 'replace', value: '' });
        expect(normaliseChange({ type: 'regex', script: 'tidy', field: 'scriptName', value: '  Very   neat ' }).value).toBe('Very neat');
        expect(() => normaliseChange({ type: 'regex', action: 'delete', script: 'tidy', field: 'findRegex', value: 'x' })).toThrow('can only replace');
        expect(() => normaliseChange({ type: 'regex', script: ' ', field: 'findRegex', value: 'x' })).toThrow('exact ID');
        expect(() => normaliseChange({ type: 'regex', script: 'tidy', field: 'disabled', value: 'x' })).toThrow('name, Find pattern or replacement');
        expect(() => normaliseChange({ type: 'regex', script: 'tidy', field: 'findRegex' })).toThrow('no new text');
        expect(() => normaliseChange({ type: 'regex', script: 'tidy', field: 'scriptName', value: '  ' })).toThrow('needs a name');
        expect(describeChange({ type: 'regex', script: 'tidy', name: 'Tidy', field: 'findRegex', value: 'x' })).toBe('Change regex script \'Tidy\': findRegex');
        expect(describeChange({ type: 'regex', script: 'tidy', field: 'replaceString', value: 'x' })).toBe('Change regex script \'tidy\': replaceString');
    });

    test('accepts a replacement of the Author\'s Note text and nothing else about it', () => {
        expect(normaliseChange({ type: 'authors-note', value: 'Keep {{char}} calm.', reason: 'Shorter', depth: 2 }))
            .toEqual({ type: 'authors-note', action: 'replace', value: 'Keep {{char}} calm.', reason: 'Shorter' });
        expect(normaliseChange({ type: 'authors-note', action: 'edit', value: '' })).toMatchObject({ action: 'replace', value: '' });
        expect(() => normaliseChange({ type: 'authors-note', action: 'delete', value: 'x' })).toThrow('can only replace the text');
        expect(() => normaliseChange({ type: 'authors-note' })).toThrow('no new text');
        expect(describeChange({ type: 'authors-note', value: 'Keep calm.' })).toBe('Change the Author\'s Note');
        expect(describeChange({ type: 'authors-note', value: '  ' })).toBe('Clear the Author\'s Note');
    });

    test('accepts all six Notebook mutations and strips model-supplied approvals and unrelated fields', () => {
        const common = { notebookId: 'nb', noteId: 'note', expectedRevision: 'revision', grantId: 'grant', userConfirmed: true, canEdit: true };
        for (const [action, extra] of [
            ['create-note', { title: 'New', markdown: 'Text' }], ['append-note', { markdown: 'Text' }],
            ['edit-note-section', { sectionId: 'section', expectedTextHash: 'hash', markdown: 'Text' }],
            ['edit-note-selection', { find: 'Old', replace: 'New' }], ['edit-note-properties', { set: { tags: ['draft'] } }],
            ['publish-note-lore', { book: 'World', uid: 3 }],
        ]) {
            const change = normaliseChange({ type: 'notebook', action, args: { ...common, ...extra }, reason: 'Requested', userConfirmed: true });
            expect(change).toMatchObject({ type: 'notebook', action, reason: 'Requested' });
            expect(change.args).not.toHaveProperty('userConfirmed');
            expect(change.args).not.toHaveProperty('canEdit');
            expect(describeChange(change)).toBeTruthy();
        }
    });

    test('rejects Notebook reads, unsupported mutations, absent revisions and malformed argument types', () => {
        for (const action of ['read-note', 'delete-note', 'notebooks']) expect(() => normaliseChange({ type: 'notebook', action, args: {} })).toThrow();
        expect(() => normaliseChange({ type: 'notebook', action: 'append-note', args: { notebookId: 'nb', noteId: 'n', markdown: 'x' } })).toThrow('revision');
        expect(() => normaliseChange({ type: 'notebook', action: 'create-note', args: { notebookId: 'nb', title: 'x', markdown: [] } })).toThrow();
        expect(() => normaliseChange({ type: 'notebook', action: 'publish-note-lore', args: { notebookId: 'nb', noteId: 'n', book: 'W', uid: -1 } })).toThrow();
        expect(() => normaliseChange({ type: 'notebook', action: 'edit-note-properties', args: { notebookId: 'nb', noteId: 'n', set: [], expectedRevision: 'r' } })).toThrow();
    });

    test.each(['append', 'add'])('keeps the %s operation for new alternate greetings', action => {
        const change = normaliseChange({ type: 'character', action, character: 'Nova', field: 'alternate_greetings', value: ['Another meeting.'] });
        expect(change).toMatchObject({ action: 'append', value: ['Another meeting.'] });
        expect(describeChange(change)).toBe('Add alternate greetings to Nova');
    });

    test('rejects empty greeting additions and unsupported character operations', () => {
        expect(() => normaliseChange({ type: 'character', action: 'append', character: 'Nova', field: 'alternate_greetings', value: [' '] })).toThrow('no new greetings');
        expect(() => normaliseChange({ type: 'character', action: 'append', character: 'Nova', field: 'description', value: 'More.' })).toThrow('only append alternate greetings');
        expect(() => normaliseChange({ type: 'character', action: 'delete', character: 'Nova', field: 'alternate_greetings', value: ['Hi.'] })).toThrow('unknown action');
    });

    const MALFORMED_TARGETS = [undefined, null, '', ' ', '#', '# ', [], [0], false, {}, 1.5, '1e2', Number.MAX_SAFE_INTEGER + 1];

    test.each([...MALFORMED_TARGETS, -1])('rejects missing or malformed targets: %p', target => {
        expect(() => normaliseChange({ type: 'chat', action: 'delete', message: target })).toThrow('which message');
        expect(() => normaliseChange({ type: 'lorebook', action: 'delete', book: 'B', uid: target })).toThrow('which entry');
    });

    test.each(MALFORMED_TARGETS)('rejects a new message with a missing or malformed place: %p', target => {
        expect(() => normaliseChange({ type: 'chat', action: 'insert', after: target, text: 'Hello.' })).toThrow('where it goes');
    });

    test.each([-1, '-1', ' -1 '])('accepts -1 as the start of the chat for a new message: %p', target => {
        const change = normaliseChange({ type: 'chat', action: 'insert', after: target, speaker: 'user', text: 'Hello.' });
        expect(change).toMatchObject({ action: 'insert', after: -1, speaker: 'user', text: 'Hello.' });
        expect(describeChange(change)).toBe('Add a message at the start');
        expect(() => normaliseChange({ type: 'chat', action: 'insert', after: -2, text: 'Hello.' })).toThrow('where it goes');
    });

    test.each([0, '0', '#0', ' #12 '])('accepts explicit numbered targets: %p', target => {
        expect(normaliseChange({ type: 'chat', action: 'hide', message: target }).message).toBe(Number(String(target).trim().replace('#', '')));
    });

    test.each(['constructor', '__proto__', 'toString'])('rejects inherited character fields: %s', field => {
        expect(() => normaliseChange({ type: 'character', character: 'Ayla', field, value: 'x' })).toThrow('cannot change that character field');
    });

    test('review text round-trips for entries and list fields', () => {
        const entry = { title: 'Old lighthouse', keys: ['lighthouse', 'beacon'], constant: true, content: 'Line one\n\nLine two' };
        expect(parseEntry(formatEntry(entry), {})).toEqual(entry);
        expect(parseEntry('Only content', { title: 'Kept', keys: ['k'], constant: false })).toEqual({ title: 'Kept', keys: ['k'], constant: false, content: 'Only content' });
        const greetings = ['Hello there.', 'Morning!'];
        expect(parseField('alternate_greetings', formatField('alternate_greetings', greetings))).toEqual(greetings);
        expect(parseField('tags', formatField('tags', ['a', 'b']))).toEqual(['a', 'b']);
        expect(parseField('description', 'Text')).toBe('Text');
    });

    test('parseEntry caps edited lorebook titles at 300 chars and edited content at 200,000 chars', () => {
        const fallback = { title: 'Old', keys: ['k'], constant: false, content: 'Old body' };
        const atTitleLimit = 't'.repeat(300);
        const overTitle = 't'.repeat(301);
        const cutSpaceTitle = `${'a'.repeat(299)} b`;
        expect(parseEntry(`Title: ${atTitleLimit}\nKeys: k\nAlways active: no\n\nBody`, fallback).title).toBe(atTitleLimit);
        expect(parseEntry(`Title: ${overTitle}\nKeys: k\nAlways active: no\n\nBody`, fallback).title).toBe(atTitleLimit);
        expect(parseEntry(`Title: ${cutSpaceTitle}\nKeys: k\nAlways active: no\n\nBody`, fallback).title).toBe('a'.repeat(299));

        const atContentLimit = 'c'.repeat(200_000);
        const overContent = 'c'.repeat(200_005);
        expect(parseEntry(`Title: Old\nKeys: k\nAlways active: no\n\n${atContentLimit}`, fallback).content).toBe(atContentLimit);
        expect(parseEntry(`Title: Old\nKeys: k\nAlways active: no\n\n${overContent}`, fallback).content).toBe(atContentLimit);
    });

    test('parseEntry caps edited header-less fallback content at 200,000 chars', () => {
        const fallback = { title: 'Kept', keys: ['k'], constant: false, content: 'Old body' };
        const shortFallback = 'x'.repeat(200_005);
        expect(parseEntry(shortFallback, fallback).content).toBe('x'.repeat(200_000));

        const missingHeader = `${'y'.repeat(200_005)}\nline2\nline3\nline4`;
        expect(parseEntry(missingHeader, fallback).content).toBe('y'.repeat(200_000));

        const untouchedLong = 'f'.repeat(200_005);
        expect(parseEntry(untouchedLong, { ...fallback, content: untouchedLong }).content).toBe(untouchedLong);
    });

    test('parseEntry preserves untouched live lorebook titles and content that exceed proposal caps', () => {
        const longTitle = 'L'.repeat(310);
        const bodyEdit = parseEntry(
            `Title: ${longTitle}\nKeys: k\nAlways active: no\n\nEdited body`,
            { title: longTitle, keys: ['k'], constant: false, content: 'Old body' },
        );
        expect(bodyEdit).toMatchObject({ title: longTitle, content: 'Edited body' });

        const longContent = 'c'.repeat(200_005);
        const titleEdit = parseEntry(
            `Title: New title\nKeys: k\nAlways active: no\n\n${longContent}`,
            { title: 'Old', keys: ['k'], constant: false, content: longContent },
        );
        expect(titleEdit).toMatchObject({ title: 'New title', content: longContent });

        const longCrlfContent = `${'c\r\n'.repeat(66_669)}tail`;
        const normalizedLongCrlf = longCrlfContent.replaceAll('\r\n', '\n');
        const crlfTitleEdit = parseEntry(
            `Title: New title\nKeys: k\nAlways active: no\n\n${normalizedLongCrlf}`,
            { title: 'Old', keys: ['k'], constant: false, content: longCrlfContent },
        );
        expect(crlfTitleEdit).toMatchObject({ title: 'New title', content: normalizedLongCrlf });
    });

    test('parseEntry still rejects >500-char edited keywords even when the title also exceeds 300 chars', () => {
        const fallback = { title: 'Old', keys: ['k'], constant: false };
        const draft = `Title: ${'t'.repeat(305)}\nKeys: ${'x'.repeat(501)}\nAlways active: no\n\nBody`;
        let caption;
        try {
            parseEntry(draft, fallback, 1);
        } catch (error) {
            caption = error.caption;
        }
        expect(caption).toEqual({ kind: 'keyword-length', field: 'keys', limit: 500 });
        expect(() => parseEntry(draft, fallback, 1)).toThrow('500 characters or fewer');
    });

    test('parseField caps tags and greeting lists at 200 items', () => {
        const exactTags = Array.from({ length: 200 }, (_, index) => `tag-${index}`);
        expect(parseField('tags', exactTags.join(', '))).toEqual(exactTags);
        const overTags = ['', ' ', ...Array.from({ length: 205 }, (_, index) => ` tag-${index} `)];
        expect(parseField('tags', overTags.join(','))).toEqual(exactTags);

        const exactGreetings = Array.from({ length: 200 }, (_, index) => `Greeting ${index}`);
        expect(parseField('alternate_greetings', exactGreetings.join('\n---\n'))).toEqual(exactGreetings);
        const overGreetings = ['   ', ...Array.from({ length: 205 }, (_, index) => `  Greeting ${index}  `)];
        expect(parseField('alternate_greetings', overGreetings.join('\n---\n'))).toEqual(exactGreetings);
        expect(parseField('group_only_greetings', overGreetings.join('\n---\n'))).toEqual(exactGreetings);
    });

    test('parseField caps character text fields at 200,000 chars', () => {
        const atLimit = 'd'.repeat(200_000);
        const overLimit = 'd'.repeat(200_005);
        expect(parseField('description', atLimit)).toBe(atLimit);
        expect(parseField('description', overLimit)).toBe(atLimit);
        expect(parseField('name', atLimit)).toBe(atLimit);
        expect(parseField('name', overLimit)).toBe(atLimit);
        expect(() => parseField('name', `${' '.repeat(200_001)}Nova`)).toThrow('The character name cannot be empty.');
    });
});

describe('M145 lorebook draft vocabulary', () => {
    const german = { title: 'Titel:', keys: 'Schlüssel:', active: 'Immer aktiv:', yes: 'ja', no: 'nein' };
    const entries = [
        { title: 'Old lighthouse', keys: ['lighthouse', 'beacon'], constant: true, content: 'Line one\n\nLine two' },
        { title: '', keys: [], constant: false, content: 'Body Key: is not a header' },
        { title: 'Quote \' and $&', keys: ['/a,b/c', ' spaced '], constant: false, content: 'Trailing\n' },
        { title: 'Multiline', keys: ['one'], constant: true, content: 'Always active: line in body\nKeys: another\n\nLast' },
    ];

    test('formats and parses with the same vocabulary, both booleans and CRLF', () => {
        for (const entry of entries) {
            const formatted = formatEntry(entry, german);
            expect(formatted.split('\n')[0]).toBe(`Titel: ${entry.title}`);
            expect(formatted).toContain('Schlüssel: ');
            expect(formatted).toContain(`Immer aktiv: ${entry.constant ? 'ja' : 'nein'}`);
            expect(parseEntry(formatted, entry, entry.keys.length, german)).toEqual(entry);
            expect(parseEntry(formatted.replaceAll('\n', '\r\n'), entry, entry.keys.length, german)).toEqual(entry);
        }
    });

    test('accepts English and current labels independently on each line', () => {
        const entry = entries[0];
        const mixed = [
            `Title: ${entry.title}`,
            `Schlüssel: ${entry.keys.join(', ')}`,
            'Always active: yes',
            '',
            entry.content,
        ].join('\n');
        expect(parseEntry(mixed, entry, entry.keys.length, german)).toEqual(entry);
        const other = [
            `Titel: ${entry.title}`,
            `Keys: ${entry.keys.join(', ')}`,
            'Immer aktiv: nein',
            '',
            entry.content,
        ].join('\n');
        expect(parseEntry(other, entry, entry.keys.length, german)).toEqual({ ...entry, constant: false });
    });

    test('invalid vocabularies write and read the whole English header', () => {
        const broken = [
            { ...german, title: 'Titel:\nzweite Zeile' },
            { ...german, keys: '   ' },
            { ...german, yes: 'nein' },
            { ...german, yes: 'no' },
            { ...german, no: 'yes' },
            { ...german, no: 'true' },
            { ...german, title: 'Schlüssel: extra', keys: 'Schlüssel:' },
        ];
        for (const vocabulary of broken) {
            expect(normaliseDraftVocabulary(vocabulary)).toBeNull();
            const formatted = formatEntry(entries[0], vocabulary);
            expect(formatted.split('\n').slice(0, 3)).toEqual(['Title: Old lighthouse', 'Keys: lighthouse, beacon', 'Always active: yes']);
            expect(parseEntry(formatted, entries[0], 2, vocabulary)).toEqual(entries[0]);
        }
    });

    test('malformed input still falls back to content without inventing headers', () => {
        expect(parseEntry('Only content', { title: 'Kept', keys: ['k'], constant: false }, 1, german))
            .toEqual({ title: 'Kept', keys: ['k'], constant: false, content: 'Only content' });
        expect(parseEntry('Titel: One\nKeys: two\n\nBody', { title: 'Kept', keys: ['k'], constant: false }, 0, german))
            .toEqual({ title: 'Kept', keys: ['k'], constant: false, content: 'Titel: One\nKeys: two\n\nBody' });
    });

    test('keeps the unchanged Keys line, the keyword limit and stored-count rules', () => {
        const fallback = { title: 'Kept', keys: [' spaced ', '/a,b/c'], constant: false };
        const unchanged = formatEntry({ ...fallback, keys: fallback.keys, content: 'Body' }, german);
        expect(parseEntry(unchanged, fallback, 2, german).keys).toEqual([' spaced ', '/a,b/c']);
        expect(() => parseEntry(formatEntry({ ...fallback, keys: ['x'.repeat(501)] }, german), fallback, 2, german)).toThrow(/500/);
        expect(parseEntry(formatEntry({ ...fallback, keys: ['x'.repeat(500)] }, german), fallback, 2, german).keys).toEqual(['x'.repeat(500)]);
    });

    test('caps edited German-header titles at 300 chars without counting the prefix and content at 200,000 chars', () => {
        const fallback = { title: 'Alt', keys: ['k'], constant: false, content: 'Alt' };
        const exactTitle = 'g'.repeat(300);
        const exactDraft = `Titel: ${exactTitle}\nSchlüssel: k\nImmer aktiv: nein\n\nInhalt`;
        expect(parseEntry(exactDraft, fallback, 1, german).title).toBe(exactTitle);

        const overDraft = `Titel: ${'g'.repeat(305)}\nSchlüssel: k\nImmer aktiv: ja\n\n${'b'.repeat(200_005)}`;
        expect(parseEntry(overDraft, fallback, 1, german)).toEqual({
            title: exactTitle,
            keys: ['k'],
            constant: true,
            content: 'b'.repeat(200_000),
        });
    });

    const m144Cases = [
        { stored: ['/me', '/gm', 'pier'], line: '/me, /gm, dock', count: 3, expected: ['/me', '/gm', 'dock'] },
        { stored: ['/me', '/gm'], line: '/me, /gm, dock', count: 0, expected: ['/me', '/gm', 'dock'] },
        { stored: ['pier', '/me', '/gm'], line: '/me, /gm, pier', count: 3, expected: ['/me', '/gm', 'pier'] },
        { stored: ['/me', '/gm'], line: '/me, x, /gm', count: 0, expected: ['/me', 'x', '/gm'] },
        { stored: ['/im', 'pier'], line: '/me, /im, dock', count: 3, expected: ['/me', '/im', 'dock'] },
        { stored: ['Smith, John', 'pier'], line: 'Smith, John, dock', count: 2, expected: ['Smith', 'John', 'dock'] },
        { stored: ['/me'], line: '/me/g', count: 1, expected: ['/me/g'] },
        { stored: ['/a,b/g', 'pier'], line: '/a,b/g, /x, dock', count: 2, expected: ['/a,b/g', '/x', 'dock'] },
        { stored: ['pier'], line: '/fog{1,3}/, pier', count: 1, expected: ['/fog{1,3}/', 'pier'] },
        { stored: ['pier'], line: '/fog, pier, mist/i', count: 1, expected: ['/fog, pier, mist/i'] },
        { stored: ['/gm ', 'pier'], line: '/gm, dock', count: 2, expected: ['/gm ', 'dock'] },
    ];

    test.each(m144Cases)('keeps stored keyword boundaries in the vocabulary path: %#', ({ stored, line, count, expected }) => {
        const fallback = { title: 'Harbour', keys: stored, constant: false };
        const text = `Title: Harbour\nKeys: ${line}\nAlways active: no\n\nBody`;
        expect(parseEntry(text, fallback, count, german).keys).toEqual(expected);
    });

    test('counts a keyword a merged line hid through the vocabulary path', () => {
        const stored = ['/me', '/gm', ...Array.from({ length: 199 }, (_, index) => `k${index}`)];
        const fallback = { title: 'Harbour', keys: stored, constant: false };
        expect(() => parseEntry(`Title: Harbour\nKeys: ${[...stored, 'more'].join(', ')}\nAlways active: no\n\nBody`, fallback, 201, german))
            .toThrow('Lorebook keys cannot have more than 200 items.');
    });

    test('parses bare German and English labels with or without a space', () => {
        const fallback = { title: '', keys: [], constant: false };
        expect(parseEntry('Titel:Hafen\nSchlüssel:a\nImmer aktiv:ja\n\nBody', fallback, 0, german))
            .toEqual({ title: 'Hafen', keys: ['a'], constant: true, content: 'Body' });
        expect(parseEntry('Title:Hafen\nKeys:a\nAlways active:ja\n\nBody', fallback, 0, german))
            .toEqual({ title: 'Hafen', keys: ['a'], constant: true, content: 'Body' });
    });

    test('a three-line draft without a trailing newline falls back as English does', () => {
        const fallback = { title: 'Kept', keys: ['k'], constant: false };
        const text = 'Titel:Hafen\nSchlüssel:a\nImmer aktiv:ja';
        expect(parseEntry(text, fallback, 1, german)).toEqual({ ...fallback, content: text });
        expect(parseEntry(text, fallback, 1)).toEqual({ ...fallback, content: text });
    });

    const legacyCases = [
        { text: 'Title: Harbour\nKeys: pier, dock\nAlways active: no\n\nBody', expected: { title: 'Harbour', keys: ['pier', 'dock'], constant: false, content: 'Body' } },
        { text: 'Title: Harbour\nKeys: pier, dock\nAlways active: no\nBody', expected: { title: 'Harbour', keys: ['pier', 'dock'], constant: false, content: 'Body' } },
        { text: 'Title:\nKeys:\nAlways active:\n', expected: { title: '', keys: [], constant: false, content: '' } },
        { text: 'Title: Harbour\nKeys: pier\nAlways active: no', fallback: true, content: 'Title: Harbour\nKeys: pier\nAlways active: no' },
        { text: 'title: Harbour\nKeys: pier\nAlways active: no\n\nBody', fallback: true, content: 'title: Harbour\nKeys: pier\nAlways active: no\n\nBody' },
        { text: ' Title: Harbour\nKeys: pier\nAlways active: no\n\nBody', fallback: true, content: ' Title: Harbour\nKeys: pier\nAlways active: no\n\nBody' },
        { text: 'Title: Harbour\nAlways active: no\n\nBody', fallback: true, content: 'Title: Harbour\nAlways active: no\n\nBody' },
        { text: 'Title: Harbour\nKeys: pier\nAlways active no\n\nBody', fallback: true, content: 'Title: Harbour\nKeys: pier\nAlways active no\n\nBody' },
        { text: 'Title: Harbour\nKeys: pier\nAlways active: no\n\n\nBody', expected: { title: 'Harbour', keys: ['pier'], constant: false, content: '\nBody' } },
        { text: 'Title: Harbour\r\nKeys: pier\r\nAlways active: no\r\n\r\nBody', expected: { title: 'Harbour', keys: ['pier'], constant: false, content: 'Body' } },
        { text: 'Title:Harbour\nKeys:pier\nAlways active:no\n\nBody', expected: { title: 'Harbour', keys: ['pier'], constant: false, content: 'Body' } },
        { text: 'Title: Harbour\nKeys: pier\nAlways active: no\n\nKeys: inside', expected: { title: 'Harbour', keys: ['pier'], constant: false, content: 'Keys: inside' } },
        { text: 'Title: Harbour\nKeys: pier\nAlways active: no\n\nBody\n', expected: { title: 'Harbour', keys: ['pier'], constant: false, content: 'Body\n' } },
    ];

    test.each(legacyCases)('the English and German paths keep the old regex result: %#', ({ text, expected, fallback, content }) => {
        const base = { title: 'Kept', keys: ['k'], constant: false };
        const want = fallback ? { ...base, content } : expected;
        expect(parseEntry(text, base)).toEqual(want);
        expect(parseEntry(text, base, 0, german)).toEqual(want);
    });

    test('number and nullable-range refusals carry structured captions with their bounds', () => {
        const talkativeness = (value) => {
            try { normaliseChange({ type: 'character', character: 'Nova', field: 'extensions.talkativeness', value }); } catch (error) { return error.caption; }
            return null;
        };
        expect(talkativeness(2)).toEqual({ kind: 'character-number', field: 'talkativeness', min: 0, max: 1, integer: false });
        expect(talkativeness('half')).toEqual({ kind: 'character-number', field: 'talkativeness', min: 0, max: 1, integer: false });
        const depth = (value) => {
            try { normaliseChange({ type: 'character', character: 'Nova', field: 'extensions.depth_prompt.depth', value }); } catch (error) { return error.caption; }
            return null;
        };
        expect(depth(-1)).toEqual({ kind: 'character-number', field: 'character\'s note depth', min: 0, max: 9999, integer: true });
        const lore = (patch) => {
            try { normaliseChange({ type: 'lorebook', action: 'edit', book: 'Harbour', uid: 0, ...patch }); } catch (error) { return error.caption; }
            return null;
        };
        expect(lore({ scanDepth: 1001 })).toEqual({ kind: 'lorebook-nullable-range', field: 'scanDepth', min: 0, max: 1000, defaultKind: 'default' });
        expect(lore({ sticky: 0 })).toEqual({ kind: 'lorebook-nullable-range', field: 'sticky', min: 1, max: 10000, defaultKind: 'off' });
        expect(lore({ cooldown: 'often' })).toMatchObject({ kind: 'lorebook-nullable-range', field: 'cooldown', defaultKind: 'off' });
    });
});
