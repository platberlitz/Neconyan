import assert from 'node:assert/strict';
import test from 'node:test';

const { prepareActiveRegex, applyActiveRegex } = await import('../src/generation/active-regex.js');
const { AGENT_REGEX_PLACEMENT } = await import('../public/scripts/extensions/in-chat-agents/regex-scripts.js');

const script = (id, findRegex) => ({ id, findRegex, replaceString: '', placement: [AGENT_REGEX_PLACEMENT.AI_OUTPUT] });
const material = {
    regexPolicy: {
        disabled: false,
        global: [script('global', '/global/g')],
        characterAllowed: ['Nova.png'],
        presetAllowed: {},
        preset: null,
        presetScripts: [],
    },
};
const nova = { extensions: { regex_scripts: [script('nova', '/nova/g')] } };

test('a request without its captured character is refused when character transformations are allowed', () => {
    assert.throws(() => prepareActiveRegex(material, { extra: {} }), /needs its captured character/);
});

test('a request that speaks as a character applies that character\'s transformations', () => {
    const scripts = prepareActiveRegex(material, { extra: { characterAvatar: 'Nova.png', character: nova } });
    assert.deepEqual(scripts.map(item => item.id), ['global', 'nova']);
});

test('a characterless request keeps global transformations and skips character ones', () => {
    const scripts = prepareActiveRegex(material, { extra: { characterScope: 'none', characterAvatar: 'Nova.png', character: nova } });
    assert.deepEqual(scripts.map(item => item.id), ['global']);
});

const rule = (find, replace, extra = {}) => ({ id: find, findRegex: find, replaceString: replace, placement: [AGENT_REGEX_PLACEMENT.AI_OUTPUT], ...extra });
const only = (...rules) => ({ regexPolicy: { ...material.regexPolicy, global: rules, characterAllowed: [] } });
const names = { user: 'Sam', char: 'Dr. (Nova)' };
const fill = (text, item, who) => applyActiveRegex(text, prepareActiveRegex(only(item), { extra: {} }, true), { ...names, ...who });
const strict = (text, item) => applyActiveRegex(text, prepareActiveRegex(only(item), { extra: {} }));

test('name placeholders are filled when the rule runs, beside captures and names holding $', () => {
    for (const [text, item, expected, who] of [
        ['Oh, unit.', rule('/(Oh, )unit/', '$1{{char}}'), 'Oh, 9S.', { char: '9S' }],
        ['*she* waves', rule('/(\\*)she(\\*)/', '$1{{char}}$2'), '*2B* waves', { char: '2B' }],
        ['hi', rule('hi', '<b>{{user}}</b>'), '<b>Cash$</b>', { user: 'Cash$' }],
        ['hi', rule('(hi)', '{{user}}'), 'Pay$1', { user: 'Pay$1' }],
        ['hi', rule('/hi/', '{{user}} {{ user }} <USER> <BOT> <CHAR> {{CHAR}}'), 'Sam Sam Sam Dr. (Nova) Dr. (Nova) Dr. (Nova)'],
        ['say {{user}} {{random::a,b}} <BOT>', rule('/say (.+)/', '$1'), 'Sam {{random::a,b}} Dr. (Nova)'],
        ['Dr. (Nova): hi', rule('/.+/', '{{match}}', { trimStrings: ['{{char}}: '] }), 'hi'],
        ['Sam waves', rule('{{user}}', 'You', { substituteRegex: 1 }), 'You waves'],
        ['Dr. (Nova): hi', rule('/^{{char}}: /', '', { substituteRegex: 2 }), 'hi'],
        ['{{user}}', rule('{{user}}', 'x'), 'x'],
    ]) assert.equal(fill(text, item, who), expected, `${item.findRegex} to ${item.replaceString}`);
});

test('captures and the whole match run for a caller that fills no names', () => {
    assert.equal(strict('say {{user}}', rule('/say (.+)/', '$1')), '{{user}}');
    assert.equal(strict('ab', rule('/(?<char>a)/', '$<char>$<char>')), 'aab');
    assert.equal(strict('Hello there', rule('/(Hello) (?<who>there)/', '$<who> $1 {{match}}')), 'there Hello Hello there');
});

test('a rule with another macro is left out of Conversation and refused elsewhere', () => {
    for (const item of [rule('x', '{{setvar::a::1}}'), rule('x', '{{random::a,b}}'), rule('x', '<GROUP>'),
        rule('x', 'y', { trimStrings: ['{{persona}}'] }), rule('{{persona}}', 'y', { substituteRegex: 1 })]) {
        const policy = only(item, rule('plain', 'rule'));
        assert.throws(() => prepareActiveRegex(policy, { extra: {} }), /cannot run some macros/);
        assert.throws(() => prepareActiveRegex(policy, { extra: {} }, true), /cannot run some macros/);
        assert.deepEqual(prepareActiveRegex(policy, { asTyped: true, extra: {} }).map(script => script.id), ['plain']);
    }
});
