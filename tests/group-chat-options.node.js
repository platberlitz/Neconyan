import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixture, png } from './roleplay-transactions-fixture.js';
import {
    findLastGroupSpeaker,
    getGroupGreetingMode,
    getGroupGreetingText,
    getGroupScenario,
    getListRotateNextAvatar,
    getMemberChattiness,
    getMemberChattinessOverride,
    isListRotateEnabled,
    resolveGroupScenario,
    sanitizeGroupOpening,
    sanitizeMemberChattiness,
    setMemberChattinessOverride,
} from '../public/scripts/group-chat-options.js';

const { write: writeCard } = await import('../src/character-card-parser.js');
const { captureRoleplayGroupSpeakers } = await import('../src/generation/roleplay-workflow-groups.js');

test('chattiness uses the group override, then the card, then the fallback', () => {
    const group = { member_talkativeness: { 'kit.png': 0.7, 'bad.png': 4, 'text.png': '0.2' } };
    assert.equal(getMemberChattiness(group, 'kit.png', { talkativeness: '0.1' }, 0.5), 0.7);
    assert.equal(getMemberChattiness(group, 'mira.png', { talkativeness: '0.1' }, 0.5), 0.1);
    assert.equal(getMemberChattiness(group, 'mira.png', { talkativeness: 0 }, 0.5), 0, 'a card at 0 stays at 0');
    assert.equal(getMemberChattiness(group, 'mira.png', {}, 0.5), 0.5);
    assert.equal(getMemberChattiness(group, 'mira.png', { talkativeness: 'chatty' }, 0.4), 0.4);
    assert.equal(getMemberChattiness(null, 'mira.png', null, 0.5), 0.5);
    // An override outside 0 to 1, or not a number, is ignored rather than trusted.
    assert.equal(getMemberChattinessOverride(group, 'bad.png'), null);
    assert.equal(getMemberChattinessOverride(group, 'text.png'), null);
    assert.equal(getMemberChattiness(group, 'bad.png', { talkativeness: 0.3 }, 0.5), 0.3);
});

test('setting and clearing an override keeps other members and never shares the old map', () => {
    const previous = { 'mira.png': 0.4 };
    const group = { member_talkativeness: previous };
    setMemberChattinessOverride(group, 'kit.png', 0.754);
    assert.deepEqual(group.member_talkativeness, { 'mira.png': 0.4, 'kit.png': 0.75 });
    assert.deepEqual(previous, { 'mira.png': 0.4 });
    setMemberChattinessOverride(group, 'kit.png', 3);
    assert.equal(group.member_talkativeness['kit.png'], 1);
    setMemberChattinessOverride(group, 'kit.png', null);
    assert.deepEqual(group.member_talkativeness, { 'mira.png': 0.4 });
    const fresh = {};
    setMemberChattinessOverride(fresh, 'kit.png', 0);
    assert.deepEqual(fresh.member_talkativeness, { 'kit.png': 0 });
});

test('the server keeps only valid overrides for current members', () => {
    assert.deepEqual(sanitizeMemberChattiness({ 'a.png': 0.2, 'b.png': 1.2, 'c.png': 0.5, 'd.png': '0.5' }, ['a.png', 'b.png', 'd.png']), { 'a.png': 0.2 });
    assert.deepEqual(sanitizeMemberChattiness(['a.png'], ['a.png']), {});
    assert.deepEqual(sanitizeMemberChattiness(null, ['a.png']), {});
});

function naturalGroup(t, groupSettings = {}) {
    const f = fixture(t, true);
    const dirs = f.scope.directories;
    fs.writeFileSync(path.join(dirs.characters, 'Other.png'), writeCard(png, JSON.stringify({ name: 'Other',
        talkativeness: 0, data: { name: 'Other', extensions: { talkativeness: 0 } } })));
    fs.writeFileSync(path.join(dirs.groups, 'group.json'), JSON.stringify({ id: 'group', members: ['Nova.png', 'Other.png'],
        disabled_members: [], chats: ['Source'], activation_strategy: 0, ...groupSettings }));
    fs.writeFileSync(f.filename, [{ chat_metadata: {} }, { is_user: true, name: 'User', mes: 'Hello there.' }]
        .map(record => JSON.stringify(record)).join('\n'));
    return captureRoleplayGroupSpeakers(f.scope, f.scope, f.source(), { effect: 'append', generationId: 1, random: () => 0.6 })
        .speakers.map(speaker => speaker.avatar);
}

test('server Natural order rolls against the group chattiness, as the page does', t => {
    // Nova's card has no value (0.5) and Other's card says 0, so a 0.6 roll picks nobody and the first member answers.
    assert.deepEqual(naturalGroup(t), ['Nova.png']);
    assert.deepEqual(naturalGroup(t, { member_talkativeness: { 'Other.png': 1 } }), ['Other.png']);
});

test('List order carries on from the last speaker only when the group asks for it', () => {
    const members = ['a.png', 'b.png', 'c.png'];
    const chat = [
        { is_user: true, mes: 'Hi' },
        { original_avatar: 'a.png', mes: 'A' },
        { original_avatar: 'b.png', mes: 'B' },
        { is_system: true, original_avatar: 'c.png', mes: 'hidden' },
        { is_user: true, mes: 'And you?' },
    ];
    assert.equal(findLastGroupSpeaker(chat, members), 'b.png');
    assert.equal(isListRotateEnabled({ members }), false, 'a group saved before the option stays off');
    assert.equal(getListRotateNextAvatar({ members }, members, chat), 'a.png');
    const rotating = { members, list_rotate: true };
    assert.equal(getListRotateNextAvatar(rotating, members, chat), 'c.png');
    assert.equal(getListRotateNextAvatar(rotating, members, [...chat, { original_avatar: 'c.png', mes: 'C' }]), 'a.png', 'wraps round');
    // A muted or away member is stepped over without losing the place.
    assert.equal(getListRotateNextAvatar(rotating, ['a.png', 'b.png'], chat), 'a.png');
    assert.equal(getListRotateNextAvatar(rotating, ['b.png', 'c.png'], [{ original_avatar: 'a.png' }]), 'b.png');
    assert.equal(getListRotateNextAvatar(rotating, members, [{ is_user: true }]), 'a.png', 'nobody has spoken yet');
    assert.equal(getListRotateNextAvatar(rotating, members, [{ original_avatar: 'gone.png' }]), 'a.png');
    assert.equal(getListRotateNextAvatar(rotating, ['b.png'], [{ original_avatar: 'b.png' }]), 'b.png', 'a lone member answers again');
    assert.equal(getListRotateNextAvatar(rotating, [], chat), '');
});

function listGroup(t, groupSettings = {}) {
    const f = fixture(t, true);
    const dirs = f.scope.directories;
    fs.writeFileSync(path.join(dirs.characters, 'Other.png'), writeCard(png, JSON.stringify({ name: 'Other', data: { name: 'Other' } })));
    fs.writeFileSync(path.join(dirs.groups, 'group.json'), JSON.stringify({ id: 'group', members: ['Nova.png', 'Other.png'],
        disabled_members: [], chats: ['Source'], activation_strategy: 1, ...groupSettings }));
    fs.writeFileSync(f.filename, [{ chat_metadata: {} }, { is_user: true, name: 'User', mes: 'Hello there.' },
        { name: 'Nova', original_avatar: 'Nova.png', mes: 'Hi.' }, { is_user: true, name: 'User', mes: 'How are things?' }]
        .map(record => JSON.stringify(record)).join('\n'));
    return captureRoleplayGroupSpeakers(f.scope, f.scope, f.source(), { effect: 'append', generationId: 1 })
        .speakers.map(speaker => speaker.avatar);
}

test('server List order carries on from the last speaker when the group asks for it, as the page does', t => {
    assert.deepEqual(listGroup(t), ['Nova.png']);
    assert.deepEqual(listGroup(t, { list_rotate: true }), ['Other.png']);
});

test('a group opens with its own greeting only when it chooses to and has one', () => {
    assert.equal(getGroupGreetingMode({}), 'member', 'groups saved before the option keep member greetings');
    assert.equal(getGroupGreetingMode({ greeting_mode: 'group' }), 'group');
    assert.equal(getGroupGreetingMode({ greeting_mode: 'other' }), 'member');
    assert.equal(getGroupGreetingText({ greeting_mode: 'group', greeting: '  The storm rolls in.  ' }), 'The storm rolls in.');
    assert.equal(getGroupGreetingText({ greeting_mode: 'member', greeting: 'Unused' }), '');
    assert.equal(getGroupGreetingText({ greeting_mode: 'group', greeting: '   ' }), '');
    assert.equal(getGroupGreetingText({ greeting_mode: 'group', greeting: 7 }), '');
});

test('the scenario comes from the chat, then the group, then the card', () => {
    assert.equal(resolveGroupScenario('Chat', 'Group', 'Card'), 'Chat');
    assert.equal(resolveGroupScenario('  ', 'Group', 'Card'), 'Group');
    assert.equal(resolveGroupScenario(undefined, '', 'Card'), 'Card');
    assert.equal(resolveGroupScenario(undefined, null, undefined), '');
    assert.equal(getGroupScenario({ scenario: ' ' }), '');
    assert.equal(getGroupScenario({ scenario: 'Harbour' }), 'Harbour');
    assert.equal(getGroupScenario(null), '');
});

test('the server keeps only text greetings and scenarios and a known greeting mode', () => {
    assert.deepEqual(sanitizeGroupOpening({ greeting: 'Hi', greeting_mode: 'group', scenario: 'Port' }), { greeting: 'Hi', greeting_mode: 'group', scenario: 'Port' });
    assert.deepEqual(sanitizeGroupOpening({ greeting: ['x'], greeting_mode: 'loud', scenario: 4 }), { greeting: '', greeting_mode: 'member', scenario: '' });
    assert.deepEqual(sanitizeGroupOpening({ greeting: 'x'.repeat(100001) }).greeting, '');
    assert.deepEqual(sanitizeGroupOpening(undefined), { greeting: '', greeting_mode: 'member', scenario: '' });
});
