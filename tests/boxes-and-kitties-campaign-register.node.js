import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    REGISTER_EVENT_TYPES,
    checkRegisterEvent,
    checkedRegisterEvents,
    emptyCampaignRegister,
    foeStats,
    implicitIntroductions,
    parseRegisterLines,
    registerId,
} from '../src/boxes-and-kitties/rules/register.js';
import { EVENT_TYPES } from '../src/boxes-and-kitties/store/event-types.js';
import { applyPreview, event } from '../src/boxes-and-kitties/rules/preview.js';
import { ENEMY_TEMPLATES } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { parseNarration, renderLines } from '../src/boxes-and-kitties/prompts/narration-format.js';
import { baseContext, openingContext } from '../src/boxes-and-kitties/prompts/context.js';
import { createStoryStreamParser } from '../src/boxes-and-kitties/story-stream.js';
import { speakerOf } from '../public/scripts/boxes-and-kitties/shared/beats.js';

const SAMPLE = [
    { type: 'npc.introduced', data: { name: 'Nahida', role: 'Dendro Archon', look: 'small, white hair', manner: 'gentle' } },
    { type: 'place.revealed', data: { name: 'The Akademiya', description: 'A tower of scholars', kind: 'indoors', mood: 'hushed' } },
    { type: 'scene.moved', data: { place: 'the-akademiya', people: ['nahida'] } },
    { type: 'clock.started', data: { label: 'Sages close the gates', size: 6, direction: 'up' } },
    { type: 'clock.ticked', data: { id: 'sages-close-the-gates', amount: 2 } },
    { type: 'foe.statted', data: { name: 'Fatui Agent', look: 'masked', role: 'elite', hp: 999, accuracy: 100 } },
    { type: 'fact.learned', data: { text: 'The Sages hid the Irminsul records.' } },
    { type: 'item.named', data: { name: 'Akasha Terminal', kind: 'device' } },
    { type: 'npc.updated', data: { id: 'nahida', manner: 'worried now' } },
];

test('every Campaign Register entry type is a logged event', () => {
    for (const type of REGISTER_EVENT_TYPES) assert.ok(EVENT_TYPES.includes(type), type);
    assert.equal(registerId('Lady Nahida!'), 'lady-nahida');
});

test('the Register accepts good entries and refuses bad ones', () => {
    const { events, dropped, register } = checkedRegisterEvents(emptyCampaignRegister(), SAMPLE, { tier: 'alley-cat', act: 1 });
    assert.equal(events.length, SAMPLE.length, JSON.stringify(dropped));
    assert.equal(register.people.nahida.manner, 'worried now');
    assert.deepEqual(register.here, { place: 'the-akademiya', people: ['nahida'] });
    assert.equal(register.clocks['sages-close-the-gates'].filled, 2);

    const fail = (type, data, ctx = {}) => checkRegisterEvent(register, type, data, ctx).errors[0];
    assert.equal(fail('npc.introduced', { name: 'Nahida' }), 'duplicate-id');
    assert.equal(fail('npc.introduced', { name: 'GM' }), 'reserved-id');
    assert.equal(fail('npc.introduced', { name: 'Jack Marlowe' }, { banned: ['Jack Marlowe'] }), 'banned-name');
    assert.equal(fail('npc.introduced', { name: 'Tighnari' }, { taken: ['tighnari'] }), 'already-known');
    assert.equal(fail('npc.introduced', { name: '' }), 'no-name');
    assert.equal(fail('npc.updated', { id: 'nobody', manner: 'x' }), 'unknown-person');
    assert.equal(fail('place.revealed', { name: 'the akademiya' }), 'duplicate-place');
    assert.equal(fail('scene.moved', { place: 'nowhere', people: [] }), 'unknown-place');
    assert.equal(fail('scene.moved', { place: 'the-akademiya', people: ['ghost'] }), 'unknown-person');
    assert.equal(fail('clock.started', { label: 'Flood', size: 5 }), 'bad-size');
    assert.equal(fail('clock.ticked', { id: 'missing' }), 'unknown-clock');
    assert.equal(fail('clock.ticked', { id: 'sages-close-the-gates', amount: 3 }), 'bad-amount');
    assert.equal(fail('fact.learned', { text: 'the sages hid the irminsul records.' }), 'duplicate-fact');
    assert.equal(fail('item.named', { name: 'Akasha Terminal' }), 'duplicate-item');
    assert.equal(fail('mystery.type', {}), 'unknown-type');
});

test('foe numbers come from the rules tables, never from the model', () => {
    const { events } = checkedRegisterEvents(emptyCampaignRegister(), [SAMPLE[5]], { tier: 'feral', act: 2 });
    const foe = events[0].data;
    assert.deepEqual(foe.stats, foeStats('elite', { tier: 'feral', act: 2 }));
    assert.notEqual(foe.stats.hp, 999);
    assert.equal(foe.stats.guard, ENEMY_TEMPLATES.elite.guard);
    assert.equal(foe.hp, undefined);
    assert.equal(foe.accuracy, undefined);
});

test('replaying the logged entries rebuilds the same Register', () => {
    const { events, register } = checkedRegisterEvents(emptyCampaignRegister(), SAMPLE, { tier: 'alley-cat' });
    const logged = events.map(entry => event(entry.type, 3, entry.data));
    const once = applyPreview({ turn: 3, seq: 1, clocks: {} }, logged);
    const twice = applyPreview({ turn: 3, seq: 1, clocks: {} }, logged);
    assert.deepEqual(once.register, register);
    assert.deepEqual(twice.register, once.register);
});

test('tail lines and new speakers become Register entries', () => {
    const tail = [
        'location: the-akademiya',
        'newPerson: Alhaitham | Scribe of the Akademiya | grey hair, green eyes | blunt',
        'newPlace: Grand Bazaar | Busy market | outdoors | lively',
        'movedTo: Grand Bazaar | Alhaitham',
        'fact: Alhaitham reads in the library at noon.',
    ].join('\n');
    const proposals = parseRegisterLines(tail);
    assert.deepEqual(proposals.map(entry => entry.type), ['npc.introduced', 'place.revealed', 'scene.moved', 'fact.learned']);
    const { events, register } = checkedRegisterEvents(emptyCampaignRegister(), proposals);
    assert.equal(events.length, 4);
    assert.deepEqual(register.here, { place: 'grand-bazaar', people: ['alhaitham'] });

    const text = '@narrate: The bazaar hums.\n@say Dehya (happy): Keep up, little scholar.';
    const strict = parseNarration(text, { speakers: {}, names: {} });
    assert.equal(strict.lines.some(line => line.tag === 'say'), false, 'pack worlds still drop unknown speakers');
    const open = parseNarration(text, { speakers: {}, names: {}, newSpeakers: true });
    const said = open.lines.find(line => line.tag === 'say');
    assert.equal(said?.speaker, 'dehya');
    assert.equal(said?.speakerName, 'Dehya');
    const intros = implicitIntroductions(open.lines, register);
    assert.deepEqual(intros, [{ type: 'npc.introduced', data: { id: 'dehya', name: 'Dehya', implicit: true } }]);
    assert.deepEqual(implicitIntroductions([{ tag: 'say', speaker: 'gm', speakerName: 'Gm' }], register), []);
});

test('live and settled speech repair model role prefixes without changing actor identity', () => {
    const names = {
        adviser: 'Ahmose', first: 'Attendant', second: 'Attendant-Two',
        'npc-gm-avatar': 'Beau', one: 'Twin', two: 'Twin', ghost: 'Ghost',
    };
    const speakers = Object.fromEntries(Object.keys(names).map(id => [id, { alive: id !== 'ghost' }]));
    const options = { speakers, names, newSpeakers: true, establishedNames: ['Meryt'] };
    const source = [
        '@narrate: The doors swing shut.',
        '@say Npc-Ahmose: We have an hour.',
        '@aside Cast-Attendant-Two (worried): He has less.',
        '@say Npc-Attendant: This way.',
        '@say npc-gm-avatar: Take a lantern.',
        '@say NPC-Éloïse d’Arc: I brought one.',
        '@say Anne-Marie: So did I.',
        '@say Npc-Twin: Unclear speaker.',
        '@say Npc-Ghost: I am still dead.',
        '@say Npc-Meryt: I am not in this room.',
        '@narrate: The lantern lights the passage.',
    ].join('\n');
    const parsed = parseNarration(source, options);
    const expected = ['adviser', 'second', 'first', 'npc-gm-avatar', 'eloise-d-arc', 'anne-marie'];
    assert.deepEqual(parsed.lines.filter(line => line.speaker).map(line => line.speaker), expected);
    assert.deepEqual(implicitIntroductions(parsed.lines, emptyCampaignRegister(), names).map(entry => entry.data.name),
        ['Éloïse d’Arc', 'Anne-Marie']);
    assert.deepEqual(parseNarration(renderLines(parsed.lines), options).lines, parsed.lines);

    const events = [];
    const stream = createStoryStreamParser({ ...options, deltaIntervalMs: 0, onEvent: evt => events.push(evt) });
    stream.push(source);
    stream.flush();
    assert.deepEqual(events.filter(evt => evt.type === 'beat-start' && evt.speaker).map(evt => evt.speaker), expected);
    assert.equal(events.find(evt => evt.type === 'beat-start' && evt.speaker === 'adviser')?.speakerName, 'Ahmose');
    assert.equal(events.find(evt => evt.type === 'beat-start' && evt.speaker === 'eloise-d-arc')?.speakerName, 'Éloïse d’Arc');
});

test('Register updates resolve legacy names and introductions cannot duplicate an established character', () => {
    const start = emptyCampaignRegister();
    start.people['npc-chephren'] = { id: 'npc-chephren', name: 'Npc-Chephren' };
    const proposals = parseRegisterLines([
        'newPerson: Npc-Ahmose | Adviser',
        'newPerson: Character-Chephren | Smuggler',
        'person: Cast-Chephren | worried',
        'newPerson: Supporting-Cast-Anne-Marie | Guard',
    ].join('\n'), start);
    const result = checkedRegisterEvents(start, proposals, { taken: ['Ahmose'] });
    assert.deepEqual(Object.keys(result.register.people).sort(), ['anne-marie', 'npc-chephren']);
    assert.equal(result.register.people['npc-chephren'].name, 'Npc-Chephren');
    assert.equal(result.register.people['npc-chephren'].manner, 'worried');
    assert.equal(result.register.people['anne-marie'].name, 'Anne-Marie');
});

test('new speech uses the available authored cast over a saved implicit prefix duplicate', () => {
    const cast = [{ id: 'royal-adviser', name: 'Ahmose' }, { id: 'npc-guard', name: 'Guard' }];
    const register = emptyCampaignRegister();
    register.people['npc-ahmose'] = { id: 'npc-ahmose', name: 'Npc-Ahmose', implicit: true };
    const state = {
        scene: { npcsPresent: ['npc-ahmose', 'royal-adviser', 'npc-guard'] },
        npcs: { 'royal-adviser': { alive: true } },
        bonds: { 'royal-adviser': 4 },
        assets: { 'cast:royal-adviser': { assetId: 'adviser-art' }, 'cast:npc-ahmose': { assetId: 'legacy-art' } },
        register,
    };
    const stored = structuredClone(state);
    const ctx = baseContext({ world: { sealed: { cast } }, state });
    const options = { ...ctx, aliases: ctx.speakerAliases, newSpeakers: true };
    const source = [
        '@narrate: The doors swing shut behind the royal adviser.',
        '@say Npc-Ahmose: We have an hour.',
        '@say Ahmose: Check the east door.',
        '@aside Npc-Ahmose (worried): We have less than an hour.',
        '@say npc-guard: I will check the west door.',
    ].join('\n');
    const lines = parseNarration(source, options).lines;
    const expected = [['say', 'royal-adviser'], ['say', 'royal-adviser'], ['aside', 'royal-adviser'], ['say', 'npc-guard']];
    const speakersOf = entries => entries.filter(entry => entry.speaker).map(entry => [entry.tag, entry.speaker]);
    assert.deepEqual(speakersOf(lines), expected);
    assert.deepEqual(implicitIntroductions(lines, register, ctx.names), []);
    const events = [];
    const stream = createStoryStreamParser({ ...options, deltaIntervalMs: 0, onEvent: evt => events.push(evt) });
    stream.push(source);
    stream.flush();
    assert.deepEqual(speakersOf(events.filter(evt => evt.type === 'beat-start')), expected);
    events.length = 0;
    stream.emitFinalBeats(lines, { replace: false });
    assert.deepEqual(speakersOf(events.filter(evt => evt.type === 'beat-start')), expected);
    assert.deepEqual(state, stored);

    const twin = { id: 'other-adviser', name: 'Ahmose' };
    const ambiguous = baseContext({ world: { sealed: { cast: [...cast, twin] } }, state: {
        ...state, scene: { npcsPresent: [...state.scene.npcsPresent, twin.id] },
    } });
    assert.equal(ambiguous.speakerAliases['npc-ahmose'], undefined, 'a matching name does not choose between two people');
    const absent = baseContext({ world: { sealed: { cast } }, state: {
        ...state, scene: { npcsPresent: ['npc-ahmose'] },
    } });
    assert.ok(absent.speakers['npc-ahmose'], 'the saved register actor is retained when no authored match is available');
});

test('custom narration retains the saved opening and previous-turn speaker in the same scene', () => {
    const campaign = { frozen: { worldMode: 'custom' } };
    const world = { sealed: { cast: [
        { id: 'royal-adviser', name: 'Ahmose', location: 'waystation' },
        { id: 'distant-guard', name: 'Minne', location: 'waystation' },
    ] } };
    const previousLines = [
        { tag: 'narrate', text: 'Minne is still at the waystation.' },
        { tag: 'say', speaker: 'royal-adviser', speakerName: 'Ahmose', text: 'Keep the lantern high.' },
    ];
    const state = {
        turn: 1,
        scene: { location: 'moor', npcsPresent: [] },
        npcs: { 'royal-adviser': { alive: true }, 'distant-guard': { alive: true } },
        assets: { 'cast:royal-adviser': { assetId: 'adviser-art', url: '/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/assets/adviser-art' } },
        opening: { lines: previousLines },
        register: emptyCampaignRegister(),
    };
    const source = [
        '@narrate: The harbour lantern flares against the fog.',
        '@say Npc-Ahmose: The lantern is lit.',
        '@say Ahmose: The safe channel lies beyond the steps.',
        '@say Npc-Minne: I left the waystation.',
    ].join('\n');
    const expected = [['royal-adviser', 'Ahmose', 'The lantern is lit.'], ['royal-adviser', 'Ahmose', 'The safe channel lies beyond the steps.']];
    for (const current of [state, { ...state, turn: 2, turns: [{ n: 1, location: 'moor', lines: previousLines }] }]) {
        const ctx = baseContext({ campaign, world, state: current });
        const options = { ...ctx, aliases: ctx.speakerAliases };
        const lines = parseNarration(source, options).lines;
        const nameAndText = line => [line.speaker, line.speakerName, line.text];
        assert.deepEqual(lines.filter(line => line.tag === 'say').map(nameAndText), expected);
        assert.deepEqual(implicitIntroductions(lines, current.register, ctx.names), []);
        const firstQuote = lines.find(line => line.tag === 'say');
        assert.equal(current.assets[`cast:${firstQuote.speaker}`].assetId, 'adviser-art');
        const onStage = speakerOf(firstQuote, { art: { actorSprites: { 'cast:royal-adviser': current.assets['cast:royal-adviser'].url } } });
        assert.equal(onStage.name, 'Ahmose');
        assert.equal(onStage.portraitUrl, current.assets['cast:royal-adviser'].url);

        const events = [];
        const stream = createStoryStreamParser({ ...options, deltaIntervalMs: 0, onEvent: evt => events.push(evt) });
        stream.push(source);
        stream.flush();
        assert.deepEqual(events.filter(evt => evt.type === 'beat-start' && evt.tag === 'say').map(evt => [evt.speaker, evt.speakerName]), expected.map(line => line.slice(0, 2)));
    }

    const unavailable = [
        { ...state, npcs: { 'royal-adviser': { alive: false } } },
        { ...state, current: { effects: [{ type: 'scene.move', location: 'moor' }] } },
        { ...state, turn: 2, turns: [{ n: 1, location: 'waystation', lines: previousLines }] },
        { ...state, kamige: {} },
    ];
    for (const current of unavailable) {
        const ctx = baseContext({ campaign, world, state: current });
        assert.ok(!ctx.speakers['royal-adviser']);
        assert.ok(!parseNarration(source, ctx).lines.some(line => line.tag === 'say'));
    }
});

test('a fresh custom opening uses present cast and can introduce genuinely new people', () => {
    const campaign = { frozen: { worldMode: 'custom' } };
    const world = { sealed: { cast: [
        { id: 'royal-adviser', name: 'Ahmose', location: 'moor' },
        { id: 'distant-guard', name: 'Minne', location: 'waystation' },
    ] } };
    const state = {
        turn: 0,
        scene: { location: 'moor', npcsPresent: ['royal-adviser'] },
        npcs: { 'royal-adviser': { alive: true }, 'distant-guard': { alive: true } },
        register: emptyCampaignRegister(),
    };
    const ctx = openingContext({ campaign, world, state });
    const options = { ...ctx, aliases: ctx.speakerAliases };
    const source = [
        '@narrate: The harbour lantern flares against the fog.',
        '@say Npc-Ahmose: The lantern is lit.',
        '@say Ahmose: The safe channel lies beyond the steps.',
        '@say Npc-Minne: I left the waystation.',
        '@say Npc-Ferryman: Mind your footing.',
    ].join('\n');
    const quotes = parseNarration(source, options).lines.filter(line => line.tag === 'say');
    assert.deepEqual(quotes.map(line => line.speaker), ['royal-adviser', 'royal-adviser', 'ferryman']);
    assert.deepEqual(implicitIntroductions(quotes, state.register, ctx.names).map(({ data }) => [data.id, data.name]), [
        ['ferryman', 'Ferryman'],
    ]);
    const events = [];
    const stream = createStoryStreamParser({ ...options, deltaIntervalMs: 0, onEvent: evt => events.push(evt) });
    stream.push(source);
    stream.flush();
    assert.deepEqual(events.filter(evt => evt.type === 'beat-start' && evt.tag === 'say').map(evt => [evt.speaker, evt.speakerName]), [
        ['royal-adviser', 'Ahmose'], ['royal-adviser', 'Ahmose'], ['ferryman', 'Ferryman'],
    ]);
});
