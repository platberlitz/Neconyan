import { beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), ''),
    getCurrentLocale: () => 'en',
    localizeMessage: text => String(text ?? ''),
    translate: text => text,
}));
const { formatSize, groupRows, LITTERBOX_FILTERS, reportLines, restoredMessage, rowDetails } = await import('../public/scripts/litterbox/wording.js');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 23, 12);
/** A row as the server sends it: the end of the timer plus the last day's notice. */
const row = (changes = {}) => ({ kind: 'character', counts: { chats: 14 }, bytes: 3_200_000, deletedAt: NOW - 2 * DAY, dueSince: null, leavesAt: NOW + 29 * DAY, ...changes });

describe('Litterbox rows', () => {
    test('say what the item is, how big it is and how long is left', () => {
        expect(rowDetails(row(), NOW)).toBe('Character · 14 chats · 3.2 MB · deleted 2 days ago · 28 days left');
        expect(rowDetails(row({ kind: 'lorebook', counts: {}, bytes: 900, deletedAt: NOW - 1000 }), NOW)).toBe('Lorebook · 900 B · deleted today · 28 days left');
    });

    test('never promise more time than there is', () => {
        expect(rowDetails(row({ leavesAt: NOW + DAY + 1000 }), NOW)).toContain('1 day left');
        expect(rowDetails(row({ dueSince: NOW - 1000, leavesAt: NOW + DAY - 1000 }), NOW)).toContain('deleted for good tomorrow');
        expect(rowDetails(row({ leavesAt: null }), NOW)).toBe('Character · 14 chats · 3.2 MB · deleted 2 days ago');
    });

    test('sizes round to one unit', () => {
        expect([0, 999, 1000, 999_499, 999_500, 412_000_000, 1_500_000_000].map(formatSize)).toEqual(['0 B', '999 B', '1 KB', '999 KB', '1.0 MB', '412.0 MB', '1.5 GB']);
    });

    test('things deleted together stay together, and nothing else does', () => {
        const rows = [{ id: 1, batch: 'a' }, { id: 2, batch: 'a' }, { id: 3, batch: 'b' }, { id: 4, batch: null }, { id: 5, batch: null }];
        expect(groupRows(rows).map(group => group.rows.map(entry => entry.id))).toEqual([[1, 2], [3], [4], [5]]);
    });

    test('every kind the server keeps has one filter button', async () => {
        const kinds = LITTERBOX_FILTERS.flatMap(([, , list]) => list);
        expect(new Set(kinds).size).toBe(kinds.length);
        expect(kinds.sort()).toEqual(['agent', 'agent-group', 'background', 'character', 'chat', 'conversation-dm', 'conversation-group', 'group', 'group-chat', 'lorebook', 'persona', 'preset', 'story']);
    });
});

describe('Litterbox restore messages', () => {
    test('name what came back', () => {
        expect(restoredMessage({ label: 'Alice', counts: { chats: 14 }, linked: { tags: ['a'] } })).toBe('Alice is back, with 14 chats and its tags.');
        expect(restoredMessage({ label: 'Alice', counts: { chats: 1 }, linked: {} })).toBe('Alice is back, with 1 chat.');
        expect(restoredMessage({ kind: 'conversation-dm', label: 'Alice', counts: { messages: 3 }, linked: {} })).toBe('Your DM with Alice is back.');
        expect(restoredMessage({ kind: 'conversation-group', label: 'Cafe', linked: {} })).toBe('The group DM \'Cafe\' is back.');
        expect(restoredMessage({ label: 'Cosy', name: 'Cosy (restored)', renamedFrom: 'Cosy' })).toBe('Cosy already exists, so this one came back as Cosy (restored).');
        expect(restoredMessage({ label: 'Alice', partial: true })).toBe('The chats are back under the Alice you have now.');
    });

    test('every code the server reports has a sentence', async () => {
        const fs = await import('node:fs');
        const folder = new URL('../src/litterbox/', import.meta.url);
        const source = fs.readdirSync(folder).map(name => fs.readFileSync(new URL(name, folder), 'utf8')).join('\n');
        const codes = new Set([...source.matchAll(/\bcode: '([a-z-]+)'/g)].map(match => match[1]));
        expect(codes.size).toBeGreaterThan(8);
        for (const code of codes) expect({ code, lines: reportLines({ label: 'Alice', report: [{ code, name: 'Gift', from: 'A', to: 'B', count: 2 }] }).length }).toEqual({ code, lines: 1 });
    });
});

describe('Litterbox policy', () => {
    let policy;
    beforeEach(async () => {
        jest.resetModules();
        policy = await import('../public/scripts/litterbox-policy.js');
    });

    test('is off until the server has answered', () => {
        expect(policy.isLitterboxOn()).toBe(false);
        policy.setLitterboxPolicy({ enabled: true, retentionDays: 7 });
        expect([policy.isLitterboxOn(), policy.litterboxTimer()]).toEqual([true, 7]);
        policy.setLitterboxPolicy({ enabled: false, retentionDays: null });
        expect([policy.isLitterboxOn(), policy.litterboxTimer()]).toEqual([false, null]);
    });

    test('tells whoever listens, until they stop', () => {
        const seen = [];
        const stop = policy.onLitterboxPolicy(state => seen.push(state.retentionDays));
        policy.setLitterboxPolicy({ enabled: true, retentionDays: 30 });
        stop();
        policy.setLitterboxPolicy({ enabled: true, retentionDays: 1 });
        expect(seen).toEqual([30]);
    });
});
