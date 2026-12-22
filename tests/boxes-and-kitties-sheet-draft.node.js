// Drafting and reviewing the character sheet in Setup (plan 8.4 and milestone
// P3): the draft reads the whole persona description and every Scenario Note,
// nothing shortened; each change the rules make to the model's proposal is
// listed; an edit cannot leave the budget; Begin uses the exact checked sheet,
// and falls back to the archetype route with no persona, after a failed draft
// and with no draft at all. A sheet belongs to the persona it was drafted from:
// a draft for another persona never carries it over. Mock connection only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import sheetDraftModule from '../src/boxes-and-kitties/modules/sheet-draft.js';
import { ARCHETYPE_SETS } from '../src/boxes-and-kitties/rules/tables/sheet-v1.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';

const LONG_DESCRIPTION = `Wren Hollow is a quiet archivist who reads old maps by candlelight. ${'She keeps every loose scrap of the old survey in a tin box and remembers the names of streams nobody else does. '.repeat(40)}LAST LINE OF THE DESCRIPTION.`;
const NOTE_ONE = `${'In the rain season Wren guides barges through the fen channels and knows every sandbar. '.repeat(25)}END OF NOTE ONE.`;
const BRAM = 'Bram Ironside is a loud dockside boxer who cannot read a map and settles arguments with his fists.';
const NOTE_TWO = 'Wren carries a brass sextant and a habit of humming sea shanties when nervous. END OF NOTE TWO.';

const PROPOSAL = {
    attributes: { strength: 3, perception: 9, endurance: 5, presence: 4, intelligence: 8, agility: 6, luck: 4 },
    training: { lore: 25, notice: 20, survival: 10, tinker: 5 },
    skillLabels: { lore: 'Old Maps', survival: 'Fen Craft' },
    specialities: [{ name: 'Channel Pilot', parent: 'survival', rank: 1, groundedIn: 'the fen note' }, { name: 'Star Sighting', parent: 'notice', rank: 1 }],
    traits: [{ name: 'Candle Reader', sentence: 'Sharp over a map, slow to trust a crowd.', edgeId: 'skill-alone', edgeParam: 'lore', flawId: 'skill-party', flawParam: 'notice' }],
    perks: [{ name: 'Fen Sense', sentence: 'Knows the water by its smell.', effectId: 'skill-ten-alone', param: 'survival' }, { name: 'Steady Hum', sentence: 'Humming keeps her calm.', effectId: 'nerve-risky' }, { name: 'Sextant', sentence: 'Always finds north.', effectId: 'skill-risky', param: 'notice' }],
    weaknesses: [{ name: 'Bookish', sentence: 'No fighter.', effectId: 'group-hurt', param: 'utility' }, { name: 'Soft Hands', sentence: 'Bruises easily.', effectId: 'harm-alone' }, { name: 'Shy', sentence: 'Hates being watched.', effectId: 'skill-party', param: 'lore' }],
};

async function withPersona(server) {
    const avatars = path.join(server.accountRoot, 'User Avatars');
    fs.mkdirSync(avatars, { recursive: true });
    for (const name of ['wren', 'bram']) fs.writeFileSync(path.join(avatars, `${name}.png`), makeCharacterPng({ name, description: 'A persona portrait.' }));
    Object.assign(server.directories, { avatars, userImages: path.join(server.accountRoot, 'user', 'images') });
    const file = path.join(server.accountRoot, 'settings.json');
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    settings.power_user = {
        personas: { 'wren.png': 'Wren Hollow', 'bram.png': 'Bram Ironside' },
        persona_descriptions: { 'bram.png': { description: BRAM, appendices: [] }, 'wren.png': { description: LONG_DESCRIPTION, appendices: [{ id: 'fen', name: 'Fen guide', description: NOTE_ONE }, { id: 'kit', name: 'Kit', description: NOTE_TWO }] } },
    };
    fs.writeFileSync(file, JSON.stringify(settings));
    return { id: 'wren.png', noteIds: ['fen', 'kit'] };
}

function answerSheets(server, text) {
    server.model.answers.set(null, () => ({ text: typeof text === 'function' ? text() : text, model: 'mock' }));
}

async function draftId(server) {
    const made = await call(server, 'POST', '/drafts', { scenarioId: 'the-lantern-below' });
    assert.equal(made.status, 201);
    return made.data.draft.id;
}

async function drafted(server, id, body) {
    const sent = await call(server, 'POST', `/drafts/${id}/sheet/draft`, body);
    assert.equal(sent.status, 202, JSON.stringify(sent.data));
    await testing.idle();
    return (await call(server, 'GET', `/drafts/${id}/sheet`)).data;
}

const BEGIN = { tier: 'feral', length: 'short', accept: true, character: { name: 'Wren', archetype: 'scholar' } };

async function begin(server, body) {
    const made = await call(server, 'POST', '/begin', { scenarioId: 'the-lantern-below', ...BEGIN, ...body });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await testing.idle();
    const id = made.data.campaignId;
    const events = fs.readFileSync(path.join(campaignDir(server.root, id), 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    const view = (await call(server, 'GET', `/campaigns/${id}`)).data;
    return { id, events, view };
}

test('the draft reads the whole persona and every Scenario Note, and lists what the rules changed', async t => {
    const server = await startServer(t);
    const persona = await withPersona(server);
    answerSheets(server, JSON.stringify(PROPOSAL));
    const id = await draftId(server);
    const none = await call(server, 'GET', `/drafts/${id}/sheet?catalogue=1`);
    assert.equal(none.data.status, 'none');
    assert.ok(none.data.catalogue.length > 20, 'the editor gets the catalogue for swaps');
    const ready = await drafted(server, id, { revision: 0, persona, tier: 'feral', powers: ['Lantern Flare'] });
    assert.equal(ready.status, 'ready');
    const request = server.model.requests.at(-1);
    const sent = JSON.stringify(request.messages);
    for (const whole of [LONG_DESCRIPTION, NOTE_ONE, NOTE_TWO]) assert.ok(sent.includes(JSON.stringify(whole).slice(1, -1)), 'nothing is shortened');
    assert.ok(sent.includes('Lantern Flare'));
    assert.ok(Number(request.maxTokens) >= 16384, 'the output budget keeps the floor');
    const sheet = ready.sheet;
    assert.ok(sheet.attributes.perception <= 8);
    assert.ok(sheet.clampNotes.includes('Perception 9 lowered to 8: the limit at creation is 8.'), 'each change is shown');
    assert.deepEqual(sheet.skillLabels, { lore: 'Old Maps', survival: 'Fen Craft' });
    assert.equal(sheet.perks[0].name, 'Fen Sense');
    assert.equal(sheet.perks[0].rule, '+10 to Fen Craft when acting alone');
    assert.deepEqual(sheet.use, { attributes: 35, training: 60, ranks: 2, perkPoints: 4, weaknessPoints: 4 });
});

test('an edit stays inside the budget, a stale revision is refused, and Begin uses the exact sheet', async t => {
    const server = await startServer(t);
    const persona = await withPersona(server);
    answerSheets(server, JSON.stringify(PROPOSAL));
    const id = await draftId(server);
    const ready = await drafted(server, id, { revision: 0, persona, tier: 'feral' });
    const edited = structuredClone(ready.sheet);
    edited.attributes.strength += 1;
    edited.attributes.luck -= 1;
    edited.perks[0].name = 'Fen Nose';
    const put = await call(server, 'PUT', `/drafts/${id}/sheet`, { revision: ready.revision, sheet: edited });
    assert.equal(put.status, 200);
    assert.equal(put.data.sheet.attributes.strength, ready.sheet.attributes.strength + 1);
    assert.equal(put.data.sheet.perks[0].name, 'Fen Nose');
    const stale = await call(server, 'PUT', `/drafts/${id}/sheet`, { revision: ready.revision, sheet: edited });
    assert.equal(stale.status, 409);
    // A request outside the budget comes back inside it.
    const greedy = structuredClone(put.data.sheet);
    greedy.attributes.strength = 8;
    greedy.training.melee = 25;
    const held = await call(server, 'PUT', `/drafts/${id}/sheet`, { revision: put.data.revision, sheet: greedy });
    assert.equal(held.status, 200);
    assert.deepEqual([held.data.sheet.use.attributes, held.data.sheet.use.training], [35, 60]);
    const kept = (await call(server, 'GET', `/drafts/${id}/sheet`)).data;
    const { events, view } = await begin(server, { persona, sheetDraftId: id, sheetRevision: kept.revision });
    const enabled = events.find(record => record.type === 'sheet.enabled');
    assert.equal(enabled.data.kind, 'persona');
    assert.equal(enabled.data.version, 'bk-sheet/1');
    assert.deepEqual(enabled.data.sheet.perks.map(perk => perk.name), kept.sheet.perks.map(perk => perk.name));
    const sheet = view.state.sheet;
    assert.deepEqual(sheet.attributes, kept.sheet.attributes);
    assert.equal(sheet.sheetKind, 'persona');
    assert.equal(sheet.skillLabels.lore, 'Old Maps');
    assert.ok(sheet.perks.every(perk => perk.rule));
    assert.equal(view.frozen?.rulesPromptVersion ?? 'bk-rules-prompt/3', 'bk-rules-prompt/3');
    // Begin used the setup up.
    assert.equal((await call(server, 'GET', `/drafts/${id}/sheet`)).status, 404);
});

test('Begin never waits: no persona, a failed draft and no draft all take the archetype route', async t => {
    const server = await startServer(t);
    const persona = await withPersona(server);
    answerSheets(server, 'not json at all');
    const id = await draftId(server);
    const failed = await drafted(server, id, { revision: 0, persona, tier: 'feral' });
    assert.equal(failed.status, 'failed');
    assert.ok(failed.reason);
    const afterFailure = await begin(server, { persona, sheetDraftId: id, sheetRevision: failed.revision });
    const withoutPersona = await begin(server, {});
    const refused = await call(server, 'POST', `/drafts/${await draftId(server)}/sheet/draft`, { revision: 0, tier: 'feral' });
    assert.equal(refused.status, 400);
    for (const { events, view } of [afterFailure, withoutPersona]) {
        const enabled = events.find(record => record.type === 'sheet.enabled');
        assert.equal(enabled.data.kind, 'archetype');
        assert.deepEqual(enabled.data.sheet.perks.map(perk => perk.name), ARCHETYPE_SETS.scholar.perks.map(perk => perk.name));
        assert.deepEqual(enabled.data.sheet.specialities, []);
        assert.equal(view.state.sheet.archetype, 'scholar');
    }
});

const BRAM_PROPOSAL = {
    attributes: { strength: 8, perception: 4, endurance: 7, presence: 5, intelligence: 3, agility: 5, luck: 3 },
    training: { melee: 25, athletics: 15, intimidate: 10 },
    skillLabels: { melee: 'Prize Fighting' },
    specialities: [{ name: 'Left Hook', parent: 'melee', rank: 1 }, { name: 'Rope Climber', parent: 'athletics', rank: 1 }],
    traits: [{ name: 'Glass Temper', sentence: 'Quick to swing, slow to think.', edgeId: 'skill-risky', edgeParam: 'melee', flawId: 'skill-party', flawParam: 'lore' }],
    perks: [{ name: 'Iron Jaw', sentence: 'Takes a punch.', effectId: 'harm-alone' }],
    weaknesses: [{ name: 'Unlettered', sentence: 'Maps are only pictures.', effectId: 'group-hurt', param: 'utility' }],
};

test('switching to a wholly different persona drafts a new sheet from that persona alone', async t => {
    const server = await startServer(t);
    const persona = await withPersona(server);
    answerSheets(server, JSON.stringify(PROPOSAL));
    const id = await draftId(server);
    const wren = await drafted(server, id, { revision: 0, persona, tier: 'feral' });
    assert.equal(wren.personaId, 'wren.png');
    assert.equal(wren.sheet.skillLabels.lore, 'Old Maps');

    const bram = { id: 'bram.png', noteIds: [] };
    // One part of a sheet is drafted again only for the persona it belongs to.
    const part = await call(server, 'POST', `/drafts/${id}/sheet/draft`, { revision: wren.revision, persona: bram, tier: 'feral', section: 'perks' });
    assert.equal(part.status, 409);
    assert.equal(part.data.error, 'no_sheet');

    answerSheets(server, JSON.stringify(BRAM_PROPOSAL));
    const started = await call(server, 'POST', `/drafts/${id}/sheet/draft`, { revision: wren.revision, persona: bram, tier: 'feral' });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    assert.equal(started.data.sheet.personaId, 'bram.png');
    assert.equal(started.data.sheet.sheet, null, 'the old sheet is not shown as the new persona\'s');
    await testing.idle();
    const ready = (await call(server, 'GET', `/drafts/${id}/sheet`)).data;
    assert.equal(ready.status, 'ready');
    const sent = JSON.stringify(server.model.requests.at(-1).messages);
    assert.ok(sent.includes(BRAM));
    assert.ok(!/Wren|Old Maps|Fen Sense|Candle Reader/.test(sent), 'nothing of the old persona or its sheet is sent');
    assert.deepEqual(ready.sheet.skillLabels, { melee: 'Prize Fighting' });
    assert.ok(!/Wren|Old Maps|Fen |Candle Reader|Channel Pilot|Bookish|Perception 9/.test(JSON.stringify(ready.sheet)), 'nothing of the old sheet or its notes is left');
    const { events, view } = await begin(server, { persona: bram, sheetDraftId: id, sheetRevision: ready.revision });
    assert.equal(events.find(record => record.type === 'sheet.enabled').data.kind, 'persona');
    assert.equal(view.state.sheet.skillLabels.melee, 'Prize Fighting');
});

test('a failed draft for a different persona leaves no sheet to edit or begin with', async t => {
    const server = await startServer(t);
    const persona = await withPersona(server);
    answerSheets(server, JSON.stringify(PROPOSAL));
    const id = await draftId(server);
    const wren = await drafted(server, id, { revision: 0, persona, tier: 'feral' });
    answerSheets(server, 'not json at all');
    const bram = { id: 'bram.png', noteIds: [] };
    const failed = await drafted(server, id, { revision: wren.revision, persona: bram, tier: 'feral' });
    assert.equal(failed.status, 'failed');
    assert.equal(failed.sheet, null);
    // An edit cannot turn the first persona's sheet into the second's.
    const edit = await call(server, 'PUT', `/drafts/${id}/sheet`, { revision: failed.revision, tier: 'feral', sheet: wren.sheet });
    assert.equal(edit.status, 409, JSON.stringify(edit.data));
    const { events } = await begin(server, { persona: bram, sheetDraftId: id, sheetRevision: failed.revision });
    const enabled = events.find(record => record.type === 'sheet.enabled');
    assert.equal(enabled.data.kind, 'archetype');
    assert.ok(!JSON.stringify(enabled.data).includes('Fen Sense'));
});

test('a failed redraft for the same persona keeps the sheet it had', async t => {
    const server = await startServer(t);
    const persona = await withPersona(server);
    answerSheets(server, JSON.stringify(PROPOSAL));
    const id = await draftId(server);
    const wren = await drafted(server, id, { revision: 0, persona, tier: 'feral' });
    answerSheets(server, 'not json at all');
    const failed = await drafted(server, id, { revision: wren.revision, persona, tier: 'feral' });
    assert.equal(failed.status, 'failed');
    assert.deepEqual(failed.sheet.perks, wren.sheet.perks);
});

test('a surprise\'s sealed premise never reaches the draft', () => {
    const messages = sheetDraftModule.buildMessages({
        persona: { name: 'Wren', description: 'An archivist.', notes: [] },
        tierId: 'alley-cat',
        sealed: true,
        brief: 'A cosy mystery on a canal.',
        genreLabel: 'Cosy Mystery',
        scenario: { title: 'SECRET TITLE', pitch: 'SECRET PITCH', premise: { setting: 'SECRET SETTING', playerRole: 'SECRET ROLE' } },
    }).messages;
    const text = JSON.stringify(messages);
    assert.ok(!/SECRET/.test(text));
    assert.ok(text.includes('A cosy mystery on a canal.'));
    assert.ok(text.includes('Cosy Mystery'));
});
