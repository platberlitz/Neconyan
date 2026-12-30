import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { campaignKeepsakes } from '../src/boxes-and-kitties/builder/notes.js';
import { houseBond } from '../src/boxes-and-kitties/content/kamige-house-bonds.js';
import { enforceHouseVoiceOnLines, hasKaomoji } from '../src/boxes-and-kitties/prompts/house-voice.js';
import { beginEvents } from '../src/boxes-and-kitties/rules/battle-flow.js';
import { homeHouseFace, houseFaces, sameHouseFace, storyHouseFaces } from '../src/boxes-and-kitties/rules/house-face.js';
import { GM_TABLE_ID, talkPartners } from '../src/boxes-and-kitties/rules/talk-targets.js';
import { bundledEntry, bundledWorldInput, SCENARIOS_DIR } from '../src/boxes-and-kitties/scenarios.js';
import { authoredWorld } from '../src/boxes-and-kitties/worldgen/authored.js';

const ID = 'written-kris';
const PERSON = { id: ID, name: 'Mecha-Kris', role: 'Archive researcher', houseFace: 'mecha-kris', starter: true };
const { scenario, world } = bundledEntry('crown-of-thistles');
const { words } = JSON.parse(readFileSync(join(SCENARIOS_DIR, `${scenario.id}.json`), 'utf8'));
const input = bundledWorldInput(scenario);

test('a written House person joins without replacing a seed person or the act-one ally', () => {
    assert.deepEqual(authoredWorld(input, words).world, world);
    const result = authoredWorld(input, { ...words, extraCast: [PERSON] });
    assert.equal(result.ok, true, result.errors.join(', '));
    assert.deepEqual(result.world.sealed.cast.slice(0, 6), world.sealed.cast);
    assert.deepEqual(result.world.sealed.allies, world.sealed.allies);
    assert.deepEqual(storyHouseFaces(result.world), { houseFaces: [{ id: 'mecha-kris', name: 'Mecha-Kris' }] });
    const ally = world.sealed.allies.find(entry => entry.joinsAct === 1);
    assert.ok(ally);
    const members = beginEvents({ turn: 0 }, { world: result.world, tierId: 'alley-cat', genreId: scenario.genre }, {
        companion: 'beau',
        leads: [{ id: 'invited-lead', name: 'Avery' }],
    }).flatMap(entry => entry.data.member ? [entry.data.member] : []);
    assert.deepEqual(members.map(member => member.id).slice(1), ['invited-lead', ID, ally.id]);
    assert.ok(!members[2].gm);
    assert.equal(members[2].npcId, ID);
    assert.deepEqual(campaignKeepsakes([{ owner: 'named:Mecha-Kris', name: 'Archive key' }], {
        player: 'Avery', gm: { id: 'beau', name: 'Beau' }, linkedPeople: houseFaces(result.world),
    }), [{ owner: 'Mecha-Kris', mine: false, name: 'Archive key', about: '' }]);
});

test('extra authored people stay bounded and House identities are unique', () => {
    const build = extraCast => authoredWorld(input, { ...words, extraCast });
    assert.ok(build([PERSON, PERSON, PERSON]).errors.includes('extraCast:people'));
    assert.equal(build([PERSON, { ...PERSON, id: 'another-kris' }]).ok, false);
    assert.equal(build([{ ...PERSON, houseFace: 'invented-house-face' }]).ok, false);
});

test('a Home card identity or equivalent name recognises the written person', () => {
    const identity = homeHouseFace({ data: { extensions: { neconyan_home_character: { id: 'mecha-kris' } } } });
    assert.equal(sameHouseFace(PERSON, { id: identity, name: 'Renamed card' }, { byName: true }), true);
    assert.equal(sameHouseFace(PERSON, { name: '  MECHA-KRIS ' }, { byName: true }), true);
    assert.equal(sameHouseFace(PERSON, { id: 'bella', name: 'Bella' }, { byName: true }), false);
});

test('a custom GM named after the written person does not get a second talk target', () => {
    const written = authoredWorld(input, { ...words, extraCast: [PERSON] }).world;
    const state = { adventure: {}, status: 'active' };
    const gm = { id: 'custom-kris', kind: 'custom', displayName: '  ＭＥＣＨＡ-ＫＲＩＳ  ' };
    assert.deepEqual(talkPartners(state, { gm, world: written }), []);
    assert.deepEqual(talkPartners(state, { gm, world }).map(person => person.id), [GM_TABLE_ID]);
    assert.deepEqual(talkPartners(state, { gm: { ...gm, displayName: 'Kris Bell' }, world: written }).map(person => person.id), [GM_TABLE_ID]);
});

test('Beau keeps his narration style and written Mecha-Kris keeps his own speech', () => {
    const line = 'Fuck. The archive is still locked.';
    const result = enforceHouseVoiceOnLines([
        { tag: 'narrate', text: 'Rain ticks against the lock.' },
        { tag: 'say', speaker: ID, text: `${line} (╬ Ò﹏Ó)` },
    ], { id: 'beau', kind: 'bundled' }, { quietSpeakers: [ID] });
    assert.equal(hasKaomoji(result[0].text), true);
    assert.equal(result[1].text, line);
});

test('the House bond can point to the cast person without changing its words or IDs', () => {
    const meters = [{ id: 'heart', role: 'closeness' }, { id: 'trust', role: 'safety' }];
    const ordinary = houseBond('mecha-kris', { meters });
    const linked = houseBond('mecha-kris', { meters, npcId: ID });
    assert.equal(linked.route.npc, ID);
    assert.equal(linked.person.events.length, 4);
    assert.deepEqual(linked.person.words, ordinary.person.words);
    assert.deepEqual(linked.person.events.map(event => event.id), ordinary.person.events.map(event => event.id));
    assert.deepEqual(linked, JSON.parse(JSON.stringify(ordinary).replaceAll('"npc-gm-avatar"', `"${ID}"`)));
});
