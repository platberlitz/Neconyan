import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMacroEnvironment, MacroRegistry, speakerMacroNames } from '../src/macros/index.js';
import { formatCastList, getCastMacroValues, getMacroCastNames, normalizeMacroCastNames } from '../public/scripts/character-cast.js';
import { companionEnvironment, resolveCompanionText } from '../src/generation/companion-context.js';

const ALL = '{{char1}}|{{char2}}|{{char3}}|{{char4}}|{{char5}}|{{char6}}|{{char7}}|{{char8}}|{{cast}}|{{castCount}}';

function environment(char, cast) {
    return createMacroEnvironment({ names: { user: 'User', char, group: char, groupNotMuted: char, notChar: 'User', ...(cast ? { cast } : {}) } });
}

function card(name, members, extensions = {}) {
    return { name, avatar: `${name}.png`, data: { name, extensions: { neconyan_cast: { version: 1, members: members.map(member => ({ name: member })) }, ...extensions } } };
}

test('cast lists read naturally without an Oxford comma', () => {
    assert.equal(formatCastList([]), '');
    assert.equal(formatCastList(['Kaveh']), 'Kaveh');
    assert.equal(formatCastList(['Kaveh', 'Alhaitham']), 'Kaveh and Alhaitham');
    assert.equal(formatCastList(['Kaveh', 'Alhaitham', 'Tighnari']), 'Kaveh, Alhaitham and Tighnari');
    assert.equal(formatCastList(['A', 'B', 'C', 'D']), 'A, B, C and D');
});

test('char1 to char8, cast and castCount follow the card cast in modern macros', () => {
    assert.equal(environment('Solo').evaluate(ALL), 'Solo||||||||Solo|0');
    assert.equal(environment('Duo', ['Kaveh']).evaluate(ALL), 'Kaveh||||||||Kaveh|1');
    assert.equal(environment('Duo', ['Kaveh', 'Alhaitham']).evaluate(ALL), 'Kaveh|Alhaitham|||||||Kaveh and Alhaitham|2');
    assert.equal(environment('Trio', ['A', 'B', 'C']).evaluate(ALL), 'A|B|C||||||A, B and C|3');
    const eight = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'];
    assert.equal(environment('Crew', eight).evaluate(ALL), 'M1|M2|M3|M4|M5|M6|M7|M8|M1, M2, M3, M4, M5, M6, M7 and M8|8');
    assert.equal(environment('Crew', eight).evaluate('{{char9}} {{char10}} {{char0}}'), '{{char9}} {{char10}} {{char0}}');
    assert.equal(environment('Duo', ['Kaveh', 'Alhaitham']).evaluate('{{CHAR2}} {{Cast}} {{castcount}}'), 'Alhaitham Kaveh and Alhaitham 2');
    assert.equal(createMacroEnvironment({}).evaluate(ALL), '|||||||||0');
});

test('a stored cast is cleaned before macros read it', () => {
    assert.deepEqual(normalizeMacroCastNames(['  Kaveh ', '', 42, 'Bad\u0000Name', 'Alhaitham', ...Array(10).fill('X')]), ['Kaveh', 'Alhaitham', 'X', 'X', 'X', 'X', 'X', 'X']);
    assert.deepEqual(normalizeMacroCastNames('Kaveh'), []);
    assert.equal(environment('Duo', 'Kaveh').evaluate('{{char1}} {{castCount}}'), 'Duo 0');
});

test('legacy macros get the same cast values on the server', () => {
    const duo = environment('Duo', ['Kaveh', 'Alhaitham']);
    assert.equal(duo.evaluate(`${ALL}|{{char9}}`, { legacy: true }), 'Kaveh|Alhaitham|||||||Kaveh and Alhaitham|2|{{char9}}');
    assert.equal(environment('Solo').evaluate(ALL, { legacy: true }), 'Solo||||||||Solo|0');
    assert.deepEqual(getCastMacroValues([], 'Solo'), { char1: 'Solo', char2: '', char3: '', char4: '', char5: '', char6: '', char7: '', char8: '', cast: 'Solo', castCount: '0' });
});

test('strict server macro checks accept the cast macros', () => {
    const duo = environment('Duo', ['Kaveh', 'Alhaitham']);
    assert.equal(duo.evaluate('{{char1}} {{char8}} {{cast}} {{castCount}}', { strictCapabilities: true }), 'Kaveh  Kaveh and Alhaitham 2');
    assert.equal(duo.evaluate('{{char2}} {{cast}} {{castCount}}', { legacy: true, strictCapabilities: true }), 'Alhaitham Kaveh and Alhaitham 2');
});

test('only char1, char2, cast and castCount are offered by autocomplete', () => {
    const visible = new Set(MacroRegistry.getAllMacros({ excludeHiddenAliases: true }).map(macro => macro.name));
    for (const name of ['char1', 'char2', 'cast', 'castCount']) assert.ok(visible.has(name), name);
    for (const name of ['char3', 'char4', 'char5', 'char6', 'char7', 'char8']) {
        assert.equal(visible.has(name), false, name);
        assert.ok(MacroRegistry.hasMacro(name), name);
    }
    assert.equal(MacroRegistry.hasMacro('char9'), false);
});

test('a name override that is not the card drops the cast', () => {
    const duo = card('Duo', ['Kaveh', 'Alhaitham']);
    assert.deepEqual(getMacroCastNames(duo, 'Duo'), ['Kaveh', 'Alhaitham']);
    assert.deepEqual(getMacroCastNames(duo, 'duo'), ['Kaveh', 'Alhaitham']);
    assert.deepEqual(getMacroCastNames(duo, ''), ['Kaveh', 'Alhaitham']);
    assert.deepEqual(getMacroCastNames(duo, 'Stranger'), []);
    assert.deepEqual(getMacroCastNames(undefined, 'Duo'), []);
    const stranger = environment('Stranger', getMacroCastNames(duo, 'Stranger'));
    assert.equal(stranger.evaluate('{{char1}}|{{char2}}|{{cast}}|{{castCount}}'), 'Stranger||Stranger|0');
});

test('switching speaker in a group takes that member card cast', () => {
    const names = { user: 'User', char: 'Duo', cast: ['Kaveh', 'Alhaitham'], group: 'Duo, Mira' };
    const members = [{ name: 'Duo', cast: ['Kaveh', 'Alhaitham'] }, { name: 'Mira' }];
    assert.deepEqual(speakerMacroNames(names, 'Duo', members), names);
    assert.deepEqual(speakerMacroNames(names, 'Mira', members), { ...names, char: 'Mira', cast: [] });
    assert.deepEqual(speakerMacroNames({ ...names, char: 'Mira', cast: [] }, 'Duo', members), { ...names, char: 'Duo', cast: ['Kaveh', 'Alhaitham'] });
    assert.deepEqual(speakerMacroNames(names, 'Stranger'), { ...names, char: 'Stranger', cast: [] });
});

test('companion notes read the cast of the card that wrote each message', () => {
    const members = [{ name: 'Duo', cast: ['Kaveh', 'Alhaitham'] }, { name: 'Mira' }];
    const macros = { names: { user: 'Ari', char: 'Duo', cast: ['Kaveh', 'Alhaitham'] }, groupMembers: members, variables: { local: {}, global: {} } };
    const messages = [{ name: 'Ari', is_user: true, mes: 'Hello.' }, { name: 'Mira', mes: 'Hi.' }, { name: 'Duo', mes: 'Greetings.' }];
    const agent = { id: 'note', name: 'Note' };
    const text = '{{char}}: {{cast}} ({{castCount}}) {{char2}}';
    for (const experimentalMacroEngine of [false, true]) {
        const options = { messages, records: [{ chat_metadata: {} }], assistantName: 'Duo', macros, agents: [],
            generationType: 'normal', snapshot: { experimentalMacroEngine } };
        assert.equal(resolveCompanionText(options, agent, text, messages[2]), 'Duo: Kaveh and Alhaitham (2) Alhaitham');
        assert.equal(resolveCompanionText(options, agent, text, messages[1]), 'Mira: Mira (0)');
        assert.equal(resolveCompanionText(options, agent, text, messages[0]), 'Duo: Kaveh and Alhaitham (2) Alhaitham');
        assert.deepEqual(companionEnvironment(options, agent, messages[1]).names.cast, []);
    }
    assert.deepEqual(macros.names.cast, ['Kaveh', 'Alhaitham'], 'the accepted job keeps its own cast');
});
