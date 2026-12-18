import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    GROUP_DIRECTOR_STRATEGY,
    GROUP_DIRECTOR_TIMEOUT_DEFAULT_SECONDS,
    GROUP_DIRECTOR_TIMEOUT_MAX_SECONDS,
    GROUP_DIRECTOR_TIMEOUT_MIN_SECONDS,
    GROUP_DIRECTOR_TIMEOUT_MS,
    appendGroupSpeakerStops,
    buildDirectorPrompt,
    buildGroupSpeakerStops,
    buildOwnLinesReminder,
    getGroupActivationStrategy,
    getGroupDirectorTimeoutMs,
    getGroupDirectorTimeoutSeconds,
    getGroupTalkBurstCount,
    getOtherMemberNames,
    isAddressedToEntireGroup,
    isHearReplyTargetEnabled,
    isKeepOwnLinesEnabled,
    parseDirectorResponse,
    pickNextListSpeaker,
    summariseMemberCard,
} from '../public/scripts/group-chat-scene.js';
import { cleanGeneratedText } from '../public/scripts/generation-format.js';

test('keep own lines is on unless a group turns it off', () => {
    assert.equal(isKeepOwnLinesEnabled({}), true);
    assert.equal(isKeepOwnLinesEnabled({ keep_own_lines: true }), true);
    assert.equal(isKeepOwnLinesEnabled({ keep_own_lines: false }), false);
});

test('hearing the line a member replies to is on unless a group turns it off', () => {
    assert.equal(isHearReplyTargetEnabled({}), true);
    assert.equal(isHearReplyTargetEnabled({ hear_reply_target: true }), true);
    assert.equal(isHearReplyTargetEnabled({ hear_reply_target: false }), false);
});

test('the reply-to setting is saved with the group, also when it is created', () => {
    const groupChats = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const server = readFileSync(new URL('../src/endpoints/groups.js', import.meta.url), 'utf8');
    assert.match(groupChats, /\$\('#rm_group_hear_reply_target'\)\.on\('input', onGroupHearReplyTargetClick\)/);
    assert.match(groupChats, /hear_reply_target: hearReplyTarget,/);
    assert.match(html, /<input id="rm_group_hear_reply_target" type="checkbox" checked \/>/);
    assert.match(server, /hear_reply_target: body\.hear_reply_target !== false/);
});

test('other member names drop the speaker, blanks and repeats', () => {
    assert.deepEqual(getOtherMemberNames(['Mira', 'Kit', '', 'Kit', 'Nova'], 'Mira'), ['Kit', 'Nova']);
});

test('speaker stops fill only the room the provider leaves after custom stops', () => {
    assert.deepEqual(appendGroupSpeakerStops(['END'], ['Kit', 'Nova', 'Ash', 'Bo'], 4), ['END', '\nKit:', '\nNova:', '\nAsh:']);
    assert.deepEqual(appendGroupSpeakerStops(['A', 'B', 'C', 'D'], ['Kit'], 4), ['A', 'B', 'C', 'D']);
    assert.deepEqual(appendGroupSpeakerStops(['\nKit:'], ['Kit', 'Nova'], undefined), ['\nKit:', '\nNova:']);
});

test('own lines reminder names the other members and the user', () => {
    const text = buildOwnLinesReminder('Mira', ['Kit', 'Nova'], 'Ana');
    assert.match(text, /Never write dialogue, actions or thoughts for Kit, Nova, Ana/);
    assert.equal(buildOwnLinesReminder('Mira', [], ''), '');
});

test('cleanup cuts at markdown-styled member names only when asked', () => {
    const reply = 'Mira smiles.\n**Kit:** I will answer for Kit.';
    const base = { power: {}, name1: 'Ana', name2: 'Mira', groupNames: ['Mira', 'Kit'], trimSentence: value => value };
    assert.equal(cleanGeneratedText(reply, base), reply);
    assert.equal(cleanGeneratedText(reply, { ...base, trimMarkdownNames: true }), 'Mira smiles.');
    assert.equal(cleanGeneratedText('Mira waves.\nKit: hi', base), 'Mira waves.');
    assert.equal(cleanGeneratedText('Mira waves.\n  *Kit*: hi', { ...base, trimMarkdownNames: true }), 'Mira waves.');
    assert.equal(cleanGeneratedText('Mira says Kit: is a word.', { ...base, trimMarkdownNames: true }), 'Mira says Kit: is a word.');
});

test('group generation wires the own-lines stops, reminder and setting', () => {
    const groupChats = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
    const openai = readFileSync(new URL('../public/scripts/openai.js', import.meta.url), 'utf8');
    const script = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const server = readFileSync(new URL('../src/endpoints/groups.js', import.meta.url), 'utf8');
    assert.match(openai, /getStoppingStrings: limit => getGroupSpeakerStopStrings\(getCustomStoppingStrings\(limit\), limit, type\)/);
    assert.match(script, /trimMarkdownNames: shouldTrimGroupMarkdownNames\(\)/);
    assert.match(groupChats, /ownLines: isKeepOwnLinesEnabled\(group\)/);
    assert.match(groupChats, /\$\('#rm_group_keep_own_lines'\)\.on\('input', onGroupKeepOwnLinesClick\)/);
    assert.match(html, /<input id="rm_group_keep_own_lines" type="checkbox" checked \/>/);
    assert.match(server, /keep_own_lines: body\.keep_own_lines !== false/);
});

test('speaker stops follow keep own lines and are shared by the page and the server', () => {
    assert.deepEqual(buildGroupSpeakerStops({}, ['Mira', 'Kit', 'Nova'], 'Mira', ['END'], 3), ['END', '\nKit:', '\nNova:']);
    assert.deepEqual(buildGroupSpeakerStops({ keep_own_lines: false }, ['Mira', 'Kit'], 'Mira', ['END']), ['END']);
    const groupChats = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
    const workflow = readFileSync(new URL('../src/generation/roleplay-workflow-groups.js', import.meta.url), 'utf8');
    assert.match(groupChats, /buildGroupSpeakerStops\(group, getGroupNames\(\), name2, existing, limit\)/);
    assert.match(workflow, /buildGroupSpeakerStops\(group, memberNames, name\)/);
});

test('only a call to the whole group makes every member answer', () => {
    for (const text of ['Everyone, sit down.', 'what do you all think', 'Y\'all ready?', 'All of you, listen.', 'Hi everybody']) {
        assert.equal(isAddressedToEntireGroup(text), true, text);
    }
    for (const text of ['all good, thanks', 'That is all.', 'Overall fine', 'allright then', '', null]) {
        assert.equal(isAddressedToEntireGroup(text), false, String(text));
    }
});

test('a group saved without a reply order uses Scene Director, and a saved Natural order stays', () => {
    assert.equal(getGroupActivationStrategy({}), GROUP_DIRECTOR_STRATEGY);
    assert.equal(getGroupActivationStrategy(null), GROUP_DIRECTOR_STRATEGY);
    assert.equal(getGroupActivationStrategy({ activation_strategy: null }), GROUP_DIRECTOR_STRATEGY);
    assert.equal(getGroupActivationStrategy({ activation_strategy: 'junk' }), GROUP_DIRECTOR_STRATEGY);
    assert.equal(getGroupActivationStrategy({ activation_strategy: 0 }), 0);
    assert.equal(getGroupActivationStrategy({ activation_strategy: '0' }), 0);
    assert.equal(getGroupActivationStrategy({ activation_strategy: 1 }), 1);
    const groupChats = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
    assert.doesNotMatch(groupChats, /activation_strategy \?\? group_activation_strategy\.NATURAL/);
    assert.match(groupChats, /const activationStrategy = getGroupActivationStrategy\(group\);/);
});

test('director card summaries keep the first sentence, without markup', () => {
    assert.equal(summariseMemberCard('<b>Mira</b> is a sharp-eyed thief. She hates the rain.'), 'Mira is a sharp-eyed thief.');
    assert.equal(summariseMemberCard(''), '');
    assert.ok(summariseMemberCard('x'.repeat(400)).length <= 140);
});

test('director prompt lists members, recent lines and the JSON answer shape', () => {
    const prompt = buildDirectorPrompt({
        members: [{ name: 'Mira', summary: 'A thief.' }, { name: 'Kit', role: 'narrator' }],
        messages: Array.from({ length: 12 }, (_, index) => ({ name: index % 2 ? 'Mira' : '', isUser: !(index % 2), text: `line ${index}` })),
        userName: 'Ana',
        maxSpeakers: 9,
    });
    assert.equal(prompt.length, 2);
    assert.match(prompt[0].content, /Choose 0 to 3 members/);
    assert.match(prompt[0].content, /Ana is the user; never choose them/);
    assert.match(prompt[0].content, /"speakers"/);
    assert.match(prompt[1].content, /- Mira: A thief\.\n- Kit \(narrator\)/);
    assert.doesNotMatch(prompt[1].content, /line 3\b/);
    assert.match(prompt[1].content, /Ana: line 4\n/);
    assert.match(prompt[1].content, /Mira: line 11\n/);
});

test('director answers map to real members, in order, capped', () => {
    const names = ['Mira', 'Kit', 'Nova', 'Ash'];
    assert.deepEqual(parseDirectorResponse('```json\n{"speakers": ["kit", "Mira"], "reason": "Kit was asked"}\n```', names),
        { speakers: ['Kit', 'Mira'], reason: 'Kit was asked' });
    assert.deepEqual(parseDirectorResponse('{"speakers": ["Kit", "Kit", "Ghost", "Nova", "Ash", "Mira"]}', names).speakers, ['Kit', 'Nova', 'Ash']);
    assert.deepEqual(parseDirectorResponse('{"speaker": "Nova"}', names).speakers, ['Nova']);
    assert.deepEqual(parseDirectorResponse('Nova should answer, then Mira.', names).speakers, ['Nova', 'Mira']);
    assert.deepEqual(parseDirectorResponse('{"speakers": [], "reason": "Mira already spoke"}', names).speakers, []);
    assert.deepEqual(parseDirectorResponse('{"speakers": ["Kit", "Nova"]}', names, 1).speakers, ['Kit']);
    assert.deepEqual(parseDirectorResponse('', names).speakers, []);
    assert.equal(parseDirectorResponse('{"speakers": []}', names).paused, true);
    assert.equal(parseDirectorResponse('{"speakers": ["Ghost"]}', names).paused, undefined);
    assert.equal(parseDirectorResponse('broken answer', names).paused, undefined);
});

test('scene director is wired into the editor, server and new groups', () => {
    const groupChats = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const server = readFileSync(new URL('../src/endpoints/groups.js', import.meta.url), 'utf8');
    const workflow = readFileSync(new URL('../src/generation/roleplay-workflow-groups.js', import.meta.url), 'utf8');
    const bookmarks = readFileSync(new URL('../public/scripts/bookmarks.js', import.meta.url), 'utf8');
    assert.match(html, /<option value="4" data-i18n="Scene Director">Scene Director<\/option>/);
    assert.match(html, /<select id="rm_group_director_profile"/);
    assert.match(server, /director_profile: typeof body\.director_profile === 'string'/);
    assert.match(workflow, /strategy === 0 \|\| strategy === 4/);
    assert.match(bookmarks, /activation_strategy: group_activation_strategy\.DIRECTOR/);
    assert.match(groupChats, /DIRECTOR: GROUP_DIRECTOR_STRATEGY/);
    assert.match(groupChats, /: group_activation_strategy\.DIRECTOR;/);
    assert.match(groupChats, /runGroupSceneDirector\(group, enabledMembers/);
});

test('let them talk defaults to three replies and never goes past eight', () => {
    assert.equal(getGroupTalkBurstCount({}), 3);
    assert.equal(getGroupTalkBurstCount(null), 3);
    assert.equal(getGroupTalkBurstCount({ talk_burst: 0 }), 3);
    assert.equal(getGroupTalkBurstCount({ talk_burst: 'abc' }), 3);
    assert.equal(getGroupTalkBurstCount({ talk_burst: '5' }), 5);
    assert.equal(getGroupTalkBurstCount({ talk_burst: 4.6 }), 5);
    assert.equal(getGroupTalkBurstCount({ talk_burst: 50 }), 8);
});

test('list order hands the next turn to the member after the last speaker', () => {
    const members = ['a.png', 'b.png', 'c.png'];
    assert.equal(pickNextListSpeaker(members, 'a.png'), 'b.png');
    assert.equal(pickNextListSpeaker(members, 'c.png'), 'a.png');
    assert.equal(pickNextListSpeaker(members, 'user.png'), 'a.png');
    assert.equal(pickNextListSpeaker(members, ''), 'a.png');
});

test('director prompt says when the user is only listening', () => {
    const members = [{ name: 'Mira', summary: '' }, { name: 'Kit', summary: '' }];
    const listening = buildDirectorPrompt({ members, messages: [], userName: 'Sam', continuing: true });
    const normal = buildDirectorPrompt({ members, messages: [], userName: 'Sam' });
    assert.match(listening[0].content, /only listening/);
    assert.doesNotMatch(normal[0].content, /only listening/);
});

test('let them talk is wired into the speaker bar, editor, director and server', () => {
    const groupChats = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const server = readFileSync(new URL('../src/endpoints/groups.js', import.meta.url), 'utf8');
    assert.match(html, /<button type="button" id="group_let_them_talk" class="menu_button menu_button_icon"/);
    assert.match(html, /<input id="rm_group_talk_burst" class="text_pole" type="number" min="1" max="8"/);
    assert.match(server, /talk_burst: Math\.min\(8, Math\.max\(1, Math\.round\(Number\(body\.talk_burst\)\) \|\| 3\)\)/);
    assert.match(groupChats, /container\.on\('click', '#group_let_them_talk', letGroupMembersTalk\);/);
    assert.match(groupChats, /await Generate\('normal', \{ suppressUserMessage: true, suppressAutoContinue: true, signal: burst\.controller\.signal \}\);/);
    assert.match(groupChats, /eventSource\.on\(event_types\.GENERATION_STOPPED, cancel\);/);
    assert.match(groupChats, /eventSource\.on\(event_types\.MESSAGE_SENT, cancel\);/);
    assert.match(groupChats, /continuing: Boolean\(burst\)/);
    assert.match(groupChats, /talk_burst: talkBurst,/);
});

test('a provider limit cut from the full stop list matches asking with that limit', () => {
    const names = ['Ada', 'Bo', 'Cy', 'Di', 'Ed', 'Fi'];
    for (const existing of [[], ['a'], ['a', 'b', 'c'], ['a', '\nBo:', 'c', 'd', 'e', 'f']]) {
        const full = appendGroupSpeakerStops(existing, names);
        for (const limit of [1, 4, 5]) {
            assert.deepEqual(full.slice(0, limit), appendGroupSpeakerStops(existing.slice(0, limit), names, limit), `${existing.length} stops, limit ${limit}`);
        }
    }
});

test('scene director timeout defaults to 30 seconds and clamps valid overrides', () => {
    assert.equal(GROUP_DIRECTOR_TIMEOUT_DEFAULT_SECONDS, 30);
    assert.equal(GROUP_DIRECTOR_TIMEOUT_MIN_SECONDS, 1);
    assert.equal(GROUP_DIRECTOR_TIMEOUT_MAX_SECONDS, 300);
    assert.equal(GROUP_DIRECTOR_TIMEOUT_MS, 30000);
    assert.equal(getGroupDirectorTimeoutSeconds({}), 30);
    assert.equal(getGroupDirectorTimeoutSeconds(null), 30);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: '' }), 30);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: 0 }), 30);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: -5 }), 30);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: 'abc' }), 30);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: 0.4 }), 1);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: 1 }), 1);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: 45 }), 45);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: '12.6' }), 13);
    assert.equal(getGroupDirectorTimeoutSeconds({ director_timeout: 999 }), 300);
    assert.equal(getGroupDirectorTimeoutMs({}), 30000);
    assert.equal(getGroupDirectorTimeoutMs({ director_timeout: 15 }), 15000);
});

test('scene director timeout is wired into the editor, runtime and server', () => {
    const groupChats = readFileSync(new URL('../public/scripts/group-chats.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    const server = readFileSync(new URL('../src/endpoints/groups.js', import.meta.url), 'utf8');
    assert.match(html, /id="rm_group_director_timeout_block"/);
    assert.match(html, /<input id="rm_group_director_timeout" class="text_pole" type="number" min="1" max="300" step="1" value="30"/);
    assert.match(server, /director_timeout: getGroupDirectorTimeoutSeconds\(body\)/);
    assert.match(server, /group\.director_timeout = getGroupDirectorTimeoutSeconds\(group\)/);
    assert.match(groupChats, /getGroupDirectorTimeoutMs\(group\)/);
    assert.match(groupChats, /function onGroupDirectorTimeoutInput\(/);
    assert.match(groupChats, /\$\('#rm_group_director_timeout'\)\.on\('change', onGroupDirectorTimeoutInput\);/);
    assert.match(groupChats, /director_timeout: directorTimeout,/);
});
