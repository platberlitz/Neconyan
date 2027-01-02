import { describe, expect, test } from '@jest/globals';
import { matchGroupChatMembers, readGroupChatImport } from '../public/scripts/chat-import-format.js';

const header = { chat_metadata: { integrity: 'a1' }, user_name: 'unused', character_name: 'unused' };
const user = { name: 'Sam', is_user: true, is_system: false, send_date: 'June 3, 2025 9:14pm', mes: 'Hello both.', extra: {} };
const reply = (name, avatar = `${name}.png`, more = {}) => ({
    name, is_user: false, is_system: false, send_date: 'June 3, 2025 9:15pm', mes: `${name} waves.`, extra: {},
    original_avatar: avatar, force_avatar: `/thumbnail?type=avatar&file=${avatar}`, ...more,
});
const plain = name => ({ name, is_user: false, is_system: false, mes: `${name} waves.`, extra: {} });
const narrator = { name: 'Narrator', is_user: false, is_system: false, mes: 'Night falls.', extra: { type: 'narrator' } };
const hiddenNote = { name: 'Note', is_user: false, is_system: true, mes: 'A note.', extra: { type: 'comment' } };
// What /sendas saves; the card is only recorded when the name belongs to another character.
const sentAs = (name, more = {}) => ({ ...plain(name), extra: { bias: null, gen_id: 1748956440000, isSmallSys: false, api: 'manual', model: 'slash command' }, ...more });
const picture = (name, extra = { media: [{ url: '/user/images/harbour.png', type: 'image' }], media_index: 0, inline_image: false }) => ({ ...plain(name), extra });
const file = (...rows) => rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n');

describe('recognising an imported group chat', () => {
    test('lists each speaker once, in the order they first spoke', () => {
        const result = readGroupChatImport(file(header, reply('Mira'), user, reply('Nova'), reply('Mira')));
        expect(result.speakers).toEqual([{ name: 'Mira', avatar: 'Mira.png' }, { name: 'Nova', avatar: 'Nova.png' }]);
    });

    test('ignores the user, narrator lines and hidden notes', () => {
        const result = readGroupChatImport(file(header, user, narrator, hiddenNote, reply('Mira')));
        expect(result.speakers.map(speaker => speaker.name)).toEqual(['Mira']);
    });

    test('a character whose only reply is hidden is still a member', () => {
        const result = readGroupChatImport(file(header, reply('Mira'), reply('Nova', 'Nova.png', { is_system: true })));
        expect(result.speakers.map(speaker => speaker.name)).toEqual(['Mira', 'Nova']);
    });

    test.each([
        ['a /sendas line from nobody\'s card', sentAs('Harbourmaster')],
        ['a visible picture', picture('SillyTavern System')],
        ['a visible picture in the older format', picture('SillyTavern System', { image: '/user/images/harbour.png', title: 'harbour' })],
    ])('%s does not hide the group or join it', (_label, post) => {
        for (const rows of [[post, reply('Mira'), user], [reply('Mira'), user, post]]) {
            expect(readGroupChatImport(file(header, ...rows))?.speakers).toEqual([{ name: 'Mira', avatar: 'Mira.png' }]);
        }
    });

    test('a member who only speaks through /sendas is still a member', () => {
        const result = readGroupChatImport(file(header, reply('Mira'), sentAs('Nova', { original_avatar: 'Nova.png' })));
        expect(result.speakers.map(speaker => speaker.name)).toEqual(['Mira', 'Nova']);
    });

    test.each([
        ['an ordinary chat', file(header, plain('Nova'), user, plain('Nova'))],
        ['an ordinary chat with one /sendas line', file(header, plain('Nova'), user, sentAs('Mira', { original_avatar: 'Mira.png' }), plain('Nova'))],
        ['an ordinary chat with an older, unmarked /sendas line', file(header, plain('Nova'), user, reply('Mira'), plain('Nova'))],
        ['an ordinary chat with /sendas lines and a picture', file(header, plain('Nova'), sentAs('Harbourmaster'), sentAs('Mira', { original_avatar: 'Mira.png' }), picture('Nova'))],
        ['a chat written only with /sendas and pictures', file(header, user, sentAs('Nova'), sentAs('Mira', { original_avatar: 'Mira.png' }), picture('Nova'))],
        ['an ordinary chat whose reply holds a picture', file(header, { ...picture('Nova'), extra: { ...picture('Nova').extra, api: 'openai', model: 'gpt-4o' } }, user, reply('Mira'))],
        ['a chat with no character replies', file(header, user, narrator)],
        ['only hidden replies', file(header, user, reply('Mira', 'Mira.png', { is_system: true }))],
        ['an empty file', ''],
        ['something that is not a chat', '{"original_avatar":"Mira.png"}\nnull\n[]\n7'],
    ])('%s stays an ordinary chat', (_label, text) => {
        expect(readGroupChatImport(text)).toBeNull();
    });

    test('blank and damaged lines do not hide the group or change the file', () => {
        const text = file(header, reply('Mira'), '', '{"name":"Nov', reply('Nova')) + '\r\n';
        const result = readGroupChatImport(text);
        expect(result.speakers).toHaveLength(2);
        expect(result.text).toBe(text);
    });

    test('a file without a header line gains one, so its first message is kept', () => {
        const text = file(reply('Mira'), user);
        const lines = readGroupChatImport(text).text.split('\n');
        expect(JSON.parse(lines[0])).toEqual({ chat_metadata: {}, user_name: 'unused', character_name: 'unused' });
        expect(lines.slice(1).join('\n')).toBe(text);
    });
});

describe('matching speakers to installed characters', () => {
    const installed = [{ name: 'Nova', avatar: 'Nova.png' }, { name: 'Mira', avatar: 'Mira2.png' },
        { name: 'Twin', avatar: 'Twin.png' }, { name: 'Twin', avatar: 'Twin1.png' }];

    test('uses the file name first, then a name only one character has', () => {
        expect(matchGroupChatMembers([{ name: 'Renamed', avatar: 'Nova.png' }, { name: 'Mira', avatar: 'Mira.png' }], installed))
            .toEqual({ members: ['Nova.png', 'Mira2.png'], missing: [] });
    });

    test('a shared name is not guessed, but its file name still matches', () => {
        expect(matchGroupChatMembers([{ name: 'Twin', avatar: 'Old.png' }, { name: 'Twin', avatar: 'Twin1.png' }], installed))
            .toEqual({ members: ['Twin1.png'], missing: ['Twin'] });
    });

    test('a missing speaker is named once and nobody is added twice', () => {
        expect(matchGroupChatMembers([{ name: 'Ghost', avatar: 'Ghost.png' }, { name: 'Ghost', avatar: 'Ghost1.png' },
            { name: 'Mira', avatar: 'Mira.png' }, { name: 'Mira', avatar: 'Mira2.png' }], installed))
            .toEqual({ members: ['Mira2.png'], missing: ['Ghost'] });
    });

    test('returns no members when nobody is installed', () => {
        expect(matchGroupChatMembers([{ name: 'Ghost', avatar: 'Ghost.png' }], installed)).toEqual({ members: [], missing: ['Ghost'] });
    });
});
