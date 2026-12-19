import { test } from 'node:test';
import assert from 'node:assert/strict';
import { avatarFileStem, characterLorebookNames, groupContextMembers } from '../public/scripts/group-member-context.js';

const group = { members: ['kit.png', 'mira.png', 'nova.png', 'oak.png'], disabled_members: ['oak.png'] };

test('group context members are the speakers first, then present members who are not muted', () => {
    assert.deepEqual(groupContextMembers({}, group, ['nova.png']), ['nova.png', 'kit.png', 'mira.png']);
    assert.deepEqual(groupContextMembers({ group_scene: { away: ['mira.png'] } }, group, ['kit.png']), ['kit.png', 'nova.png']);
});

test('an away or muted speaker still brings their own context, but nobody else who is away or muted', () => {
    const metadata = { group_scene: { away: ['mira.png'] } };
    assert.deepEqual(groupContextMembers(metadata, group, ['mira.png']), ['mira.png', 'kit.png', 'nova.png']);
    assert.deepEqual(groupContextMembers(metadata, group, ['oak.png']), ['oak.png', 'kit.png', 'nova.png']);
});

test('group context members ignore speakers who left the group and malformed records', () => {
    assert.deepEqual(groupContextMembers({}, group, ['removed.png']), ['kit.png', 'mira.png', 'nova.png']);
    assert.deepEqual(groupContextMembers({}, null, ['kit.png']), []);
    assert.deepEqual(groupContextMembers({}, { members: ['kit.png', null, ''] }), ['kit.png']);
});

test('character lorebooks are the card book, then extra books linked by avatar file name', () => {
    const charLore = [{ name: 'kit', extraBooks: ['Kit extra', 'Kit book', 7] }, { name: 'mira', extraBooks: 'broken' }];
    assert.equal(avatarFileStem('kit.png'), 'kit');
    assert.equal(avatarFileStem('kit.v2.webp'), 'kit.v2');
    assert.deepEqual(characterLorebookNames({ data: { extensions: { world: 'Kit book' } } }, 'kit.png', charLore), ['Kit book', 'Kit extra']);
    assert.deepEqual(characterLorebookNames({ data: { data: { extensions: { world: 'File book' } } } }, 'kit.png', []), ['File book']);
    assert.deepEqual(characterLorebookNames({ data: { extensions: {} } }, 'mira.png', charLore), []);
    assert.deepEqual(characterLorebookNames(null, 'nova.png', null), []);
});
