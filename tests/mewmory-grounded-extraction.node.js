import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { newState, putRecord, syncSources, validateRecord } from '../src/mewmory/core.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { applyExtraction, applyTargetedRepair, extractionInput, targetedRepairInput } = await import('../src/mewmory/processing.js');

const post = (mes, extra = {}) => ({ name: 'Narrator', is_user: false, mes, ...extra });
const claim = (field, value, quote, ref, replaces) => ({ field, value, quote, ref, replaces });
const nayuta = claims => ({ id: 'entity:nayuta', kind: 'entity', entityId: 'npc:nayuta', name: 'Nayuta', isCharacter: true,
    subjectIds: ['npc:nayuta'], claims });
const npcState = claims => ({ id: 'state:nayuta', kind: 'state', entityId: 'npc:nayuta', subjectIds: ['npc:nayuta'], claims });
const find = (state, id) => state.records.find(record => record.id === id);

function story(messages, context = []) {
    const state = newState({ chat: 'Crossing', character: 'Narrator.png' });
    syncSources(state, messages.map((message, index) => ({ ...message, send_date: 'crossing-' + index })), context);
    return state;
}

function update(state, indices, records, decisions, activeNpcIds = []) {
    const input = extractionInput(state, indices.map(index => state.timeline[index]), Math.max(...indices));
    const pending = [];
    const skipped = [];
    applyExtraction(state, { records, commitmentDecisions: decisions, activeNpcIds }, input, skipped, skipped, pending);
    return { input, pending, skipped };
}

test('an exact excerpt repairs missing refs and keeps an ambiguous NPC claim out until it can be attributed', () => {
    const state = story([
        post('Nayuta is the surveyor. Nayuta is known as Kite. Nayuta carries a brass map.'),
        post('Nova followed Nayuta. She checked the gauge.'),
        post('Nayuta checked the gauge. Nayuta carries a leather map.'),
    ]);
    const [intro, ambiguous, repair] = state.timeline;
    state.activeNpcIds = ['npc:chosen'];
    const { input, pending } = update(state, [0, 1, 2], [nayuta([
        claim('name', 'Nayuta', 'Nayuta is the surveyor.'),
        claim('text', 'Nayuta is the surveyor.', 'Nayuta is the surveyor.'),
        claim('aliases', 'Kite', 'Nayuta is known as Kite.', intro),
        claim('text', 'Nayuta checked the gauge.', 'She checked the gauge.', ambiguous),
    ]), npcState([claim('text', 'Nayuta carries a brass map.', 'Nayuta carries a brass map.', intro)])], [], ['npc:nayuta']);
    assert.equal(find(state, 'entity:nayuta').text, 'Nayuta is the surveyor.');
    assert.deepEqual(find(state, 'entity:nayuta').aliases, ['Kite']);
    assert.deepEqual(find(state, 'entity:nayuta').refs, [intro]);
    assert.deepEqual(state.sceneNpcIds, ['npc:nayuta']);
    assert.deepEqual(state.activeNpcIds, ['npc:chosen']);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].proposal.claim.value, 'Nayuta checked the gauge.');
    assert.deepEqual(targetedRepairInput(input, pending).pendingClaims, [pending[0].proposal]);
    assert.deepEqual(applyTargetedRepair(state, { records: [] }, input, pending), pending);
    const repaired = applyTargetedRepair(state, { records: [nayuta([
        claim('text', 'Nayuta checked the gauge.', 'Nayuta checked the gauge.', repair),
        claim('text', 'Nayuta carries a leather map.', 'Nayuta carries a leather map.', repair),
    ])] }, input, pending);
    assert.deepEqual(repaired, []);
    assert.equal(find(state, 'entity:nayuta').text, 'Nayuta is the surveyor. Nayuta checked the gauge.');
    assert.deepEqual(find(state, 'entity:nayuta').aliases, ['Kite']);
    assert.equal(find(state, 'state:nayuta').text, 'Nayuta carries a brass map.');
});

test('a real but unrelated source and an inherited card cannot support a new fact', () => {
    const state = story([
        post('Nayuta is a surveyor. Nayuta has silver eyes.'),
        post('Nova has black hair. Nova wears a green coat.'),
    ], [{ id: 'character:nova', type: 'character', name: 'Nova', entityId: 'npc:nova', text: 'Nova is the captain.' }]);
    const [intro, other] = state.timeline;
    const card = state.contextSources[0];
    putRecord(state, validateRecord(state, { id: 'entity:nova', kind: 'entity', entityId: 'npc:nova', name: 'Nova',
        text: 'Nova is the captain.', aliases: ['Captain'], isCharacter: true, refs: [card] }, { asOf: -1, origin: 'character_card' }));
    const nova = structuredClone(find(state, 'entity:nova'));
    const { pending } = update(state, [0, 1], [nayuta([
        claim('name', 'Nayuta', 'Nayuta is a surveyor.', intro),
        claim('text', 'Nayuta is a surveyor.', 'Nayuta is a surveyor.', intro),
        claim('appearance', 'Nayuta has black hair.', 'Nova has black hair.', other),
    ]), { id: 'entity:nova', kind: 'entity', entityId: 'npc:nova', name: 'Nova', refs: [card], text: 'Nova is a surveyor.' }]);
    assert.equal(find(state, 'entity:nayuta').appearance, '');
    assert.deepEqual(find(state, 'entity:nova'), nova);
    assert.deepEqual(pending.map(group => group.recordId), ['entity:nayuta', 'entity:nova']);
});

test('a same-record state replacement keeps unrelated facts and refuses a mismatched source revision', () => {
    const state = story([
        post('Nayuta carries a brass map. Nayuta wears a red coat.'),
        post('Nayuta carries a leather map. Nayuta is at the lookout.'),
    ]);
    const [first, second] = state.timeline;
    update(state, [0], [npcState([
        claim('text', 'Nayuta carries a brass map.', 'Nayuta carries a brass map.', first),
        claim('text', 'Nayuta wears a red coat.', 'Nayuta wears a red coat.', first),
    ])]);
    const { pending } = update(state, [1], [npcState([
        claim('text', 'Nayuta carries a leather map.', 'Nayuta carries a leather map.', second, 'Nayuta carries a brass map.'),
        claim('text', 'Nayuta is at the lookout.', 'Nayuta is at the lookout.', { ...second, revision: 99 }),
    ])]);
    assert.equal(find(state, 'state:nayuta').text, 'Nayuta carries a leather map. Nayuta wears a red coat.');
    assert.deepEqual(find(state, 'state:nayuta').refs, [first, second]);
    assert.equal(pending.length, 1);
});

const playerCard = { id: 'character:player', type: 'character', entityId: 'player', name: 'Robin', text: 'Robin' };
const playerState = changes => ({ id: 'state:player', kind: 'state', entityId: 'player', ...changes });

test('first-person and witnessed handovers ground a player state under the player’s saved alias', () => {
    const witnessed = 'Mara sees Robin give Ada the brass compass.';
    const state = story([post('I give Mara the key.', { name: 'Robin', is_user: true }), post(witnessed, { name: 'Mara' })], [playerCard]);
    const [first, second] = state.timeline;
    putRecord(state, validateRecord(state, { id: 'entity:player', kind: 'entity', entityId: 'player', name: 'Robin',
        text: 'Robin', aliases: ['Ro'], refs: state.contextSources }, { asOf: -1 }));
    const given = update(state, [0], [playerState({ text: 'Ro has given Mara the key.', refs: [first] })]);
    assert.deepEqual(given.pending, []);
    const seen = update(state, [1], [playerState({ claims: [claim('text', 'Ro handed the brass compass to Ada.', witnessed, second)] })]);
    assert.deepEqual(seen.pending, []);
    assert.equal(find(state, 'state:player').text, 'Ro has given Mara the key. Ro handed the brass compass to Ada.');
    assert.deepEqual(find(state, 'state:player').refs, [first, second]);
    assert.deepEqual(find(state, 'entity:player').aliases, ['Ro']);
});

test('a player handover needs the stated giver, receiver and object in a completed action', () => {
    for (const [text, isPlayer] of [
        ['I did not give Mara the key.', true],
        ['I will give Mara the key.', true],
        ['I watched as Nova gave Mara the key.', true],
        ['I give Mara the key.', false],
        ['I give Nova the key.', true],
        ['I give Mara the compass attached to the key.', true],
        ['I give Mara a drawing of the key.', true],
    ]) {
        const state = story([post(text, { name: isPlayer ? 'Robin' : 'Nova', is_user: isPlayer })], [playerCard]);
        const [ref] = state.timeline;
        const result = update(state, [0], [playerState({ claims: [claim('text', 'Robin has given Mara the key.', text, ref)] })]);
        assert.equal(find(state, 'state:player'), undefined, text);
        assert.equal(result.pending.length, 1, text);
    }
});

test('a player handover verifies the full proposition and exact modifiers', () => {
    const text = 'I give Mara the brass key at the gate before dawn.';
    const state = story([post(text, { name: 'Robin', is_user: true })], [playerCard]);
    const [ref] = state.timeline;
    const recorded = 'Robin has given the brass key to Mara at the gate before dawn.';
    const props = [recorded, recorded.replace('dawn', 'noon'),
        recorded.replace(/\.$/u, ' and purchased a yacht.'), recorded.replace(/\.$/u, ', buying a yacht afterward.')];
    const { pending } = update(state, [0], [playerState({ claims: props.map(value => claim('text', value, text, ref)) })]);
    assert.equal(find(state, 'state:player').text, recorded);
    assert.deepEqual(pending.map(group => group.proposal.claim.value), props.slice(1));
});

test('a handover question or hypothetical witness cannot verify an affirmative player state', () => {
    const affirmative = 'Robin has given Ada the brass compass.';
    for (const [text, quote, isPlayer] of [
        ['I give Ada the brass compass?', 'I give Ada the brass compass', true],
        ['Tomorrow Mara will see Robin give Ada the brass compass.', 'Robin give Ada the brass compass', false],
        ['Nobody saw Robin give Ada the brass compass.', 'Robin give Ada the brass compass', false],
    ]) {
        const state = story([post(text, { name: isPlayer ? 'Robin' : 'Mara', is_user: isPlayer })], [playerCard]);
        const [ref] = state.timeline;
        assert.equal(update(state, [0], [playerState({ claims: [claim('text', affirmative, quote, ref)] })]).pending.length, 1);
        assert.equal(find(state, 'state:player'), undefined, text);
    }
});

test('another character’s first-person dialogue in a player turn stays pending with a full ref or clipped quote', () => {
    const value = 'Robin has given Ada the key.';
    const quote = 'I give Ada the key.';
    for (const text of ['Mara says, “I am ready. I give Ada the key.”', 'Mara says, "I am ready. I give Ada the key."']) {
        const state = story([post(text, { name: 'Robin', is_user: true })], [playerCard]);
        const [ref] = state.timeline;
        assert.equal(update(state, [0], [playerState({ text: value, refs: [ref] })]).pending.length, 1);
        assert.equal(update(state, [0], [playerState({ claims: [claim('text', value, quote, ref)] })]).pending.length, 1);
        assert.equal(find(state, 'state:player'), undefined);
    }
    const state = story([post('Mara says, “I am ready.” I give Ada the key.', { name: 'Robin', is_user: true })], [playerCard]);
    assert.deepEqual(update(state, [0], [playerState({ claims: [claim('text', value, quote, state.timeline[0])] })]).pending, []);
    assert.equal(find(state, 'state:player').text, value);
});

test('the recorded Crossing reply preserves the exact introduction when its proposed description pads the location', () => {
    const state = story([
        post('The ferry bell rings as Nova opens the ticket office.', { name: 'Nova' }),
        post('At the ticket office I meet Nayuta, the new tide surveyor. A white crescent scar crosses her left eyebrow.', { is_user: true }),
        post('Nayuta opens the blue tin to show a brass tide gauge. “Count twice,” she says, tapping it twice.', { name: 'Nova' }),
    ]);
    const chosen = 'Nayuta, the new tide surveyor';
    const { pending } = update(state, [0, 1, 2], [{ ...nayuta([
        claim('text', 'Nayuta is the new tide surveyor at the ferry stop.', chosen),
    ]), text: 'Nayuta is the new tide surveyor at the ferry stop.' }], [], ['npc:nayuta']);
    assert.equal(find(state, 'entity:nayuta').name, 'Nayuta');
    assert.equal(find(state, 'entity:nayuta').text, chosen + '.');
    assert.deepEqual(find(state, 'entity:nayuta').refs, [state.timeline[1]]);
    assert.deepEqual(state.sceneNpcIds, ['npc:nayuta']);
    assert.deepEqual(pending.map(row => row.proposal.claim.field), ['text']);
});

test('the provider’s name field can contain a gloss when an exact Crossing or Lost Property quote names the NPC', () => {
    const crossing = 'At the ticket office I meet Nayuta, the new tide surveyor.';
    const state = story([post(crossing)]);
    const field = claim('name', 'Nayuta is the new tide surveyor.', 'Nayuta, the new tide surveyor');
    const first = update(state, [0], [nayuta([field])], [], ['npc:nayuta']);
    assert.equal(find(state, 'entity:nayuta').name, 'Nayuta');
    assert.equal(find(state, 'entity:nayuta').text, 'Nayuta, the new tide surveyor.');
    assert.deepEqual(first.pending, []);

    const signature = 'The woman at the counter signs the ledger “Nayuta.”';
    const signed = story([post(signature, { name: 'Nova' })]);
    const signedNpc = { id: 'entity:npc:nayuta', kind: 'entity', name: 'Nayuta',
        claims: [claim('name', 'The woman at the counter identifies herself as Nayuta by signing the ledger.', signature)] };
    update(signed, [0], [signedNpc], [], ['entity:npc:nayuta']);
    const record = find(signed, signedNpc.id);
    assert.equal(record.name, 'Nayuta');
    assert.equal(record.entityId, 'npc:nayuta');
    assert.equal(record.text, signature);
    assert.deepEqual(record.refs, signed.timeline);
    assert.deepEqual(signed.sceneNpcIds, ['npc:nayuta']);
    update(signed, [0], [signedNpc, { ...signedNpc, id: 'entity:another' }], [], ['npc:nayuta']);
    assert.deepEqual(signed.records.map(item => item.id), [signedNpc.id]);
});

test('an NPC fact belongs to its local subject and ambiguous quoted dialogue is left out of events', () => {
    const observation = 'Nova says Nayuta wears red gloves.';
    const dialogue = 'Without looking up, she arranges the parcel labels by shade of ink. “Everything has an address,” she murmurs. Then Nova calls me over to help with the jammed luggage lift.';
    const state = story([post(observation), post(dialogue, { name: 'Nova' })], [
        { id: 'character:nova', type: 'character', name: 'Nova', entityId: 'npc:nova', text: 'Nova tends the station.' },
    ]);
    const nova = { id: 'entity:nova', kind: 'entity', name: 'Nova', entityId: 'npc:nova', isCharacter: true,
        claims: [claim('name', 'Nova', 'Nova tends the station.'), claim('appearance', 'Nova wears red gloves.', observation)] };
    const result = update(state, [0, 1], [nova, nayuta([
        claim('name', 'Nayuta', observation), claim('appearance', 'Nayuta wears red gloves.', 'Nayuta wears red gloves.'),
    ]), {
        id: 'event:labels', kind: 'event', text: 'Nova murmured “Everything has an address.”', refs: [state.timeline[1]],
    }, { id: 'event:lift', kind: 'event', text: 'Nova called the visitor to the jammed luggage lift.', refs: [state.timeline[1]] }]);
    assert.equal(find(state, 'entity:nova').appearance, '');
    assert.equal(find(state, 'entity:nayuta').appearance, 'Nayuta wears red gloves.');
    assert.equal(find(state, 'event:labels'), undefined);
    assert.ok(find(state, 'event:lift'));
    assert.equal(result.skipped.length, 1);
});

test('an NPC does not inherit a relative’s appearance or an uncertain profession', () => {
    const relative = 'Nova’s brother wears red gloves.';
    const uncertain = 'Nova might be a surgeon.';
    const state = story([post(relative), post(uncertain)]);
    const result = update(state, [0, 1], [{ id: 'entity:nova', kind: 'entity', entityId: 'npc:nova', name: 'Nova', isCharacter: true,
        claims: [claim('name', 'Nova', uncertain), claim('appearance', 'Nova wears red gloves.', relative),
            claim('text', 'Nova is a surgeon.', uncertain)] }]);
    assert.equal(find(state, 'entity:nova').text, 'Nova');
    assert.equal(find(state, 'entity:nova').appearance, '');
    assert.deepEqual(result.pending.map(group => group.proposal.claim.field), ['appearance', 'text']);
});

test('a scan requires a record list and an explicit empty list has no NPC recovery', () => {
    const state = story([post('A quiet crossing.')]);
    const input = extractionInput(state, state.timeline, 0);
    assert.throws(() => applyExtraction(state, {}, input), /Extracted records is not a list/);
    assert.throws(() => applyExtraction(state, { records: {} }, input), /Extracted records is not a list/);
    assert.deepEqual(update(state, [0], []).pending, []);
});

const soupId = 'commitment:soup';
const letterId = 'commitment:letter';
const promise = (id, text, triggerTerms, ref, attrs = {}) => ({ id, kind: 'commitment', ownerId: 'npc:rowan',
    subjectIds: ['npc:rowan'], text, triggerTerms, refs: [ref], ...attrs });

function savePromise(state, proposal, asOf) {
    return putRecord(state, validateRecord(state, proposal, { asOf, origin: 'objective_extractor' }), { automatic: true });
}

function decision(record, ref, quote, outcome = 'fulfilled') {
    return { id: record.id, version: record.version, outcome, action: quote, evidence: { ref, quote } };
}

test('cited restaurant orders stay events while a cited deferred promise and consequential restaurant deal qualify', () => {
    const order = 'Rowan ordered mushroom soup.';
    const promiseText = 'Rowan promised to deliver Ada’s letter tomorrow.';
    const deal = 'Rowan promised to repay the restaurant debt every winter.';
    const state = story([post(order), post(promiseText), post(deal)]);
    const [first, second, third] = state.timeline;
    const result = update(state, [0, 1, 2], [promise(soupId, order, ['mushroom soup'], first, { action: 'serve mushroom soup', opening: { ref: first, quote: order } }),
        promise(letterId, promiseText, ['Ada’s letter'], second, { action: 'deliver Ada’s letter', opening: { ref: second, quote: promiseText } }),
        promise('commitment:debt', deal, ['restaurant debt'], third, { action: 'repay the restaurant debt', opening: { ref: third, quote: deal } }),
        { id: 'event:order', kind: 'event', text: order, refs: [first] }]);
    assert.equal(find(state, soupId), undefined);
    assert.equal(find(state, letterId).status, 'active');
    assert.equal(find(state, 'commitment:debt').status, 'active');
    assert.ok(find(state, 'event:order'));
    assert.deepEqual(result.pending, []);
});

test('an older open promise is selected within the same 24 related records on an indirect cue', () => {
    const promiseText = 'Rowan promised to deliver Ada’s letter tomorrow.';
    const state = story([post(promiseText), ...Array.from({ length: 24 }, (_, index) => post('Here it is, trinket ' + index)), post('Here it is.')]);
    savePromise(state, promise(letterId, promiseText, ['Ada’s letter'], state.timeline[0]), 0);
    for (let index = 1; index <= 24; index++) putRecord(state, validateRecord(state, {
        id: 'event:trinket-' + index, kind: 'event', text: 'Here it is, trinket ' + index, refs: [state.timeline[index]],
    }, { asOf: index, origin: 'objective_extractor' }), { automatic: true });
    const input = extractionInput(state, [state.timeline[25]], 25);
    assert.equal(input.existing.length, 24);
    assert.deepEqual(input.commitmentChecks, [{ id: letterId, version: 1 }]);
    assert.ok(input.existing.some(record => record.id === letterId));
});

test('an event-only reply saves the meal while repair closes a legacy order under its original ID', () => {
    const order = 'Rowan ordered mushroom soup.';
    const meal = 'Rowan ate the mushroom soup and paid the bill.';
    const state = story([post(order), post(meal), post('Rowan put on a new coat.')]);
    const [first, second, third] = state.timeline;
    const original = savePromise(state, promise(soupId, order, ['mushroom soup'], first), 0);
    const { input, pending } = update(state, [1, 2], [{ id: 'event:meal', kind: 'event', text: meal, refs: [second] }]);
    assert.ok(find(state, 'event:meal'));
    assert.equal(find(state, soupId).status, 'active');
    assert.equal(pending.length, 1);
    assert.equal(targetedRepairInput(input, pending).commitmentChecks[0].id, soupId);
    assert.deepEqual(applyTargetedRepair(state, { records: [], commitmentDecisions: [decision(original, third, 'Rowan put on a new coat.')] }, input, pending), pending);
    const repair = { records: [], commitmentDecisions: [decision(original, second, meal)] };
    assert.deepEqual(applyTargetedRepair(state, repair, input, pending), []);
    assert.equal(find(state, soupId).status, 'resolved');
    assert.equal(find(state, soupId).version, 2);
    assert.deepEqual(find(state, soupId).refs, [first, second]);
    assert.match(find(state, soupId).text, /Fulfilled: “Rowan ate/);
    assert.equal(state.audit.find(entry => entry.recordId === soupId && entry.afterVersion === 2).before.status, 'active');
    assert.deepEqual(applyTargetedRepair(state, repair, input, pending), []);
    assert.equal(find(state, soupId).version, 2);
});

test('a matching event beside an open decision needs review, while an unrelated event does not', () => {
    const first = 'Rowan ordered mushroom soup.';
    const meal = 'Rowan ate the mushroom soup and paid the bill.';
    const other = 'Rowan made an appointment.';
    const state = story([post(first), post(meal), post(other)]);
    const record = savePromise(state, promise(soupId, first, ['mushroom soup'], state.timeline[0]), 0);
    const open = [{ id: record.id, version: record.version, outcome: 'open' }];
    const unrelated = update(state, [2], [{ id: 'event:appointment', kind: 'event', text: other, refs: [state.timeline[2]] }], open);
    assert.deepEqual(unrelated.pending, []);
    const related = update(state, [1], [{ id: 'event:meal', kind: 'event', text: meal, refs: [state.timeline[1]] }], open);
    assert.equal(related.pending[0].recordId, soupId);
    assert.deepEqual(applyTargetedRepair(state, { records: [], commitmentDecisions: open }, related.input, related.pending), related.pending);
});

test('a deferred promise stays open across ambiguity, the wrong delivery and wrong ID; an identified handoff closes it', () => {
    const start = 'Rowan promised to deliver Ada’s blue letter tomorrow.';
    const wrong = 'Rowan delivered Ben’s blue letter to Ada.';
    const close = 'Ada broke the seal on the blue letter that Rowan handed her.';
    const state = story([post(start), post('Here it is.'), post(wrong), post(close)]);
    const [opening, ambiguous, wrongRef, closing] = state.timeline;
    const record = savePromise(state, promise(letterId, start, ['Ada’s blue letter'], opening), 0);
    const empty = update(state, [1], [], [decision(record, ambiguous, 'Here it is.')]);
    assert.equal(empty.pending[0].recordId, letterId);
    const wrongTarget = update(state, [2], [], [decision(record, wrongRef, wrong)]);
    assert.equal(wrongTarget.pending[0].recordId, letterId);
    const unknown = update(state, [3], [], [{ ...decision(record, closing, close), id: 'commitment:another' }]);
    assert.equal(unknown.pending[0].recordId, letterId);
    assert.equal(find(state, letterId).status, 'active');
    const resolved = update(state, [3], [], [decision(record, closing, close)]);
    assert.deepEqual(resolved.pending, []);
    assert.deepEqual(find(state, letterId).refs, [opening, closing]);
    assert.equal(find(state, letterId).status, 'resolved');
});

test('contradictory reports and author edits prevent a closure, while explicit cancellation retains both sources', () => {
    const start = 'Rowan promised to deliver Ada’s letter tomorrow.';
    const delivered = 'I delivered Ada’s letter.';
    const denied = 'Rowan did not deliver Ada’s letter.';
    const release = 'Ada released Rowan from delivering Ada’s letter.';
    const state = story([post(start), post(delivered, { name: 'Rowan' }), post(denied), post(release)]);
    const [opening, second, , fourth] = state.timeline;
    const record = savePromise(state, promise(letterId, start, ['Ada’s letter'], opening), 0);
    assert.equal(update(state, [1, 2], [], [decision(record, second, delivered)]).pending.length, 1);
    const input = extractionInput(state, [fourth], 3);
    putRecord(state, validateRecord(state, { ...record, text: start + ' The author confirmed this promise.' }, { asOf: 0, origin: 'author' }));
    applyExtraction(state, { records: [], commitmentDecisions: [decision(record, fourth, release, 'cancelled')] }, input);
    assert.equal(find(state, letterId).status, 'active');

    const clean = story([post(start), post(release)]);
    const cleanRecord = savePromise(clean, promise(letterId, start, ['Ada’s letter'], clean.timeline[0]), 0);
    assert.deepEqual(update(clean, [1], [], [decision(cleanRecord, clean.timeline[1], release, 'cancelled')]).pending, []);
    assert.match(find(clean, letterId).text, /Cancelled: “Ada released Rowan/);
    assert.deepEqual(find(clean, letterId).refs, clean.timeline);
});

test('structured extractor evidence keeps a French undertaking and recovers its same-action closure without English cues', () => {
    const original = 'Nayuta promet de livrer la lettre demain.';
    const later = 'Nayuta a livré la lettre.';
    const state = story([post(original), post(later)]);
    const [first, second] = state.timeline;
    update(state, [0], [promise(letterId, original, ['la lettre'], first, {
        ownerId: 'npc:nayuta', subjectIds: ['npc:nayuta'], action: 'remettre le courrier',
        opening: { ref: first, quote: original, actorQuote: 'Nayuta', actionQuote: 'livrer', targetQuote: 'la lettre', stakeQuote: 'demain' },
    })]);
    const record = find(state, letterId);
    assert.equal(record.commitmentProof.actionQuote, 'livrer');
    const { input, pending } = update(state, [1], []);
    assert.equal(pending.length, 1);
    const value = { records: [], commitmentDecisions: [{ ...decision(record, second, later), action: 'Le courrier a été remis.',
        evidence: { ref: second, quote: later, actorQuote: 'Nayuta', actionQuote: 'livré', targetQuote: 'la lettre' } }] };
    assert.deepEqual(applyTargetedRepair(state, value, input, pending), []);
    assert.equal(find(state, letterId).status, 'resolved');
    assert.equal(find(state, letterId).commitmentProof.actionQuote, 'livrer');
    assert.deepEqual(find(state, letterId).refs, state.timeline);
});

test('a generic English action may close on its irregular inflection but does not close for the wrong actor or reported denial', () => {
    const original = 'Robin promises to sing the anthem tomorrow.';
    const wrong = 'Cedar sang the anthem for Robin.';
    const denial = 'Cedar denied that Robin sang the anthem.';
    const reported = 'Robin says Cedar sang the anthem.';
    const later = 'Robin sang the anthem.';
    const state = story([post(original), post(wrong), post(denial), post(reported), post(later)]);
    const [first, second, third, fourth, fifth] = state.timeline;
    const id = 'commitment:anthem';
    update(state, [0], [promise(id, original, ['anthem'], first, {
        ownerId: 'npc:robin', opening: { ref: first, quote: original, actorQuote: 'Robin', actionQuote: 'sing', targetQuote: 'the anthem', stakeQuote: 'tomorrow' },
    })]);
    const record = find(state, id);
    const cites = (ref, quote) => ({ ...decision(record, ref, quote), evidence: { ref, quote, actorQuote: 'Robin', actionQuote: 'sang', targetQuote: 'the anthem' } });
    assert.equal(update(state, [1], [], [cites(second, wrong)]).pending.length, 1);
    assert.equal(update(state, [2], [], [cites(third, 'Robin sang the anthem.')]).pending.length, 1);
    const thirdParty = cites(fourth, reported);
    thirdParty.evidence.actionQuote = 'says Cedar sang the anthem';
    assert.equal(update(state, [3], [], [thirdParty]).pending.length, 1);
    assert.equal(find(state, id).status, 'active');
    assert.deepEqual(update(state, [4], [], [cites(fifth, later)]).pending, []);
    assert.equal(find(state, id).status, 'resolved');
});

test('a structured delivery checks the original recipient even when the summary omits her', () => {
    const opening = 'Robin promises to deliver the sealed letter to Ada tomorrow.';
    const wrong = 'Robin delivered the sealed letter to Bea.';
    const right = 'Robin delivered the sealed letter to Ada.';
    const state = story([post(opening), post(wrong), post(right)]);
    const [first, second, third] = state.timeline;
    update(state, [0], [promise(letterId, 'Robin promises to deliver the sealed letter tomorrow.', ['sealed letter'], first, {
        ownerId: 'npc:robin', opening: { ref: first, quote: opening, actorQuote: 'Robin', actionQuote: 'deliver', targetQuote: 'the sealed letter', stakeQuote: 'tomorrow' },
    })]);
    const record = find(state, letterId);
    const cites = (ref, quote) => ({ ...decision(record, ref, quote), evidence: {
        ref, quote, actorQuote: 'Robin', actionQuote: 'delivered', targetQuote: 'the sealed letter',
    } });
    assert.equal(update(state, [1], [], [cites(second, wrong)]).pending.length, 1);
    assert.equal(find(state, letterId).status, 'active');
    assert.deepEqual(update(state, [2], [], [cites(third, right)]).pending, []);
    assert.equal(find(state, letterId).status, 'resolved');
    assert.deepEqual(find(state, letterId).refs, [first, third]);
});

function cedarState(handoff) {
    const opening = 'I will deliver this letter to Ada at the north gate tomorrow';
    const original = 'I order a bowl of mushroom soup. Then I show Nova a sealed letter and make her a promise: ' + opening + '.';
    const id = 'commitment:robin-deliver-letter';
    const state = story([
        post('At the Cedar Table, Robin takes a seat. A waitress sets down a menu.', { name: 'Nova' }),
        post(original, { name: 'Robin', is_user: true }),
        post('Nova thanks Robin for promising to bring the sealed letter to Ada. The waitress takes the soup order back to the kitchen.', { name: 'Nova' }),
        post('The waitress serves Robin the mushroom soup. Robin eats the soup, pays for lunch and leaves with Nova. The sealed letter is still in Robin’s satchel.', { name: 'Nova' }),
        post('The next morning at the north gate ' + handoff, { name: 'Robin', is_user: true }),
    ], [
        { id: 'character:player', type: 'character', name: 'A different persona', entityId: 'player', text: 'A different persona' },
        { id: 'character:nova', type: 'character', name: 'Nova', entityId: 'npc:nova', text: 'Nova manages a rural ferry stop.' },
    ]);
    putRecord(state, validateRecord(state, { id: 'entity:nova', kind: 'entity', entityId: 'npc:nova', name: 'Nova',
        text: 'Nova manages a rural ferry stop.', isCharacter: true, refs: [state.contextSources.find(ref => ref.id === 'character:nova')] },
    { asOf: -1, origin: 'character_card' }));
    const [, promiseRef, thanksRef, lunchRef, handoffRef] = state.timeline;
    const proposed = promise(id, 'Robin promised Nova to deliver the sealed letter to Ada at the north gate tomorrow.',
        ['sealed letter', 'Ada', 'north gate'], promiseRef, {
            ownerId: 'player', subjectIds: ['player', 'npc:nova'], action: 'Deliver the sealed letter to Ada at the north gate.',
            opening: { ref: promiseRef, quote: opening, actorQuote: 'I', actionQuote: 'deliver', targetQuote: 'this letter', stakeQuote: 'tomorrow' },
        });
    const event = { id: 'event:robin-promises-letter', kind: 'event', refs: [promiseRef, thanksRef],
        text: 'Robin showed Nova a sealed letter and promised to deliver it to Ada at the north gate tomorrow; Nova thanked Robin for the promise.' };
    const lunch = { id: 'event:robin-lunch', kind: 'event', refs: [lunchRef],
        text: 'The waitress served Robin the mushroom soup; Robin ate it, paid for lunch and left with Nova. The sealed letter was still in Robin’s satchel.' };
    return { state, proposed, event, lunch, handoffRef };
}

const cedarHandoff = 'I place the sealed letter in Ada’s hands. Ada breaks the seal and reads it.';
const cedarAction = 'Robin handed the sealed letter to Ada at the north gate the next morning, and Ada broke the seal and read it.';
const cedarExcerpt = 'place the sealed letter in Ada’s hands';

for (const ordinary of [
    { trace: '79fb7d2c', actionQuote: 'place', targetQuote: 'the sealed letter', repairOutcome: 'open' },
    { trace: '22397cb1', actionQuote: cedarExcerpt, targetQuote: 'Ada', repairOutcome: 'fulfilled' },
]) {
    test(`Cedar ${ordinary.trace} preserves the promise through lunch and closes on the recorded ordinary evidence`, () => {
        const { state, proposed, event, lunch, handoffRef } = cedarState(cedarHandoff);
        if (ordinary.trace === '22397cb1') {
            proposed.text = proposed.text.replace('the sealed letter', 'a sealed letter');
            proposed.refs.push(state.timeline[2]);
        }
        assert.deepEqual(update(state, [0, 1, 2], [proposed, event]).pending, []);
        const opened = find(state, proposed.id);
        assert.equal(opened.ownerId, 'player');
        assert.deepEqual(opened.subjectIds, ['player', 'npc:nova']);
        assert.equal(opened.commitmentProof.quote, proposed.opening.quote);
        assert.deepEqual(update(state, [3], [lunch], [{ id: proposed.id, version: 1, outcome: 'open' }]).pending, []);
        assert.equal(find(state, proposed.id).version, 1);
        assert.deepEqual(state.records.filter(record => record.kind === 'commitment').map(record => record.id), [proposed.id]);
        const response = { id: proposed.id, version: 1, outcome: 'fulfilled', action: cedarAction, evidence: {
            ref: handoffRef, quote: cedarHandoff, actorQuote: 'I', actionQuote: ordinary.actionQuote, targetQuote: ordinary.targetQuote,
        } };
        assert.equal(update(state, [4], [], [{ ...response, version: 2 }]).pending.length, 1);
        assert.equal(find(state, proposed.id).status, 'active');
        const beforeClosure = structuredClone(state);
        assert.deepEqual(update(state, [4], [], [response]).pending, []);
        assert.equal(find(state, proposed.id).status, 'resolved');
        assert.equal(find(state, proposed.id).version, 2);
        assert.deepEqual(find(state, proposed.id).refs, [state.timeline[1], handoffRef]);

        const { input, pending } = update(beforeClosure, [4], []);
        const quote = 'The next morning at the north gate ' + (ordinary.repairOutcome === 'open' ? cedarHandoff : cedarHandoff.split('. ')[0] + '.');
        const repair = { id: proposed.id, version: 1, outcome: ordinary.repairOutcome, action: 'deliver', evidence: {
            ref: handoffRef, quote, actorQuote: 'I', actionQuote: cedarExcerpt, targetQuote: 'the sealed letter',
        } };
        assert.deepEqual(applyTargetedRepair(beforeClosure, { records: [], commitmentDecisions: [repair] }, input, pending),
            ordinary.repairOutcome === 'open' ? pending : []);
        assert.equal(find(beforeClosure, proposed.id).status, ordinary.repairOutcome === 'open' ? 'active' : 'resolved');
    });
}

test('a handoff with overlapping opening excerpts still requires the promised object, recipient and action', () => {
    for (const [quote, actionQuote] of [
        [cedarHandoff, cedarExcerpt],
        ['I place the sealed letter in Bea’s hands. Ada breaks the seal and reads it.', 'place the sealed letter in Bea’s hands'],
        ['I place a packet in Ada’s hands while keeping the sealed letter in my satchel.', 'place a packet in Ada’s hands'],
        ['I place a packet in Ada’s hands. Ada sees the sealed letter in my satchel.', 'place a packet in Ada’s hands'],
        ['Ada denied that I place the sealed letter in Ada’s hands.', cedarExcerpt],
    ]) {
        const { state, proposed, event, handoffRef } = cedarState(quote);
        proposed.opening.actionQuote = 'deliver this letter to Ada';
        proposed.opening.targetQuote = 'Ada';
        update(state, [0, 1, 2], [proposed, event]);
        assert.equal(find(state, proposed.id).commitmentProof.targetQuote, 'Ada');
        const attempt = { id: proposed.id, version: 1, outcome: 'fulfilled', action: cedarAction,
            evidence: { ref: handoffRef, quote, actorQuote: 'I', actionQuote, targetQuote: 'Ada' } };
        const correct = quote === cedarHandoff;
        assert.equal(update(state, [4], [], [attempt]).pending.length, correct ? 0 : 1);
        assert.equal(find(state, proposed.id).status, correct ? 'resolved' : 'active');
    }
});
