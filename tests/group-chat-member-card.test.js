import { jest } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    getCurrentLocale: () => 'en',
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), ''),
    translate: text => text,
}));

const { describeGroupMemberCard, speakingOrdinal } = await import('../public/scripts/group-chat-member-card.js');

describe('group member card text', () => {
    test('speaking order reads 1st, 2nd, 3rd, 4th and 11th to 13th', () => {
        expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 103].map(speakingOrdinal))
            .toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '103rd']);
    });

    test('the status line lists presence, role, queue place and chattiness', () => {
        const card = describeGroupMemberCard({ name: 'Juniper', narrator: true, queuePosition: 1, queueNames: ['Juniper'], chattiness: 70 });
        expect(card).toEqual({ status: 'Here · Narrator / GM · speaks 1st · Chattiness 70%', hint: '', blocked: false });
    });

    test('a queue of two or more explains that Speak now runs it in order', () => {
        const card = describeGroupMemberCard({ name: 'Bram', queuePosition: 2, queueNames: ['Juniper', 'Bram', 'Pip'], chattiness: null });
        expect(card.status).toBe('Here · speaks 2nd');
        expect(card.hint).toBe('Speak now runs your queue in order: Juniper, Bram and Pip.');
    });

    test('muted and away members are blocked and told how to bring them back', () => {
        expect(describeGroupMemberCard({ name: 'Pip', muted: true })).toEqual({
            status: 'Here · Muted',
            hint: 'Muted: unmute to let them speak.',
            blocked: true,
        });
        expect(describeGroupMemberCard({ name: 'Saffron', away: true })).toEqual({
            status: 'Away',
            hint: 'Away: bring them back to let them speak.',
            blocked: true,
        });
    });
});
