import test from 'node:test';
import assert from 'node:assert/strict';

import { getArtSearchIndex, matchCampaignArt, matchScenarioSprite } from '../src/boxes-and-kitties/art/match.js';

// A synthetic pack: the pinned manifest has no scenario sprites yet.
const CHAPTER = 'test-scenario-chapter';
const sprite = (id, scenario, names, head = { top: 0.05, h: 0.14 }) => ({
    id, kind: 'scenario-sprite', genre: 'cosmic-horror', chapter: CHAPTER, file: `${id}.webp`,
    w: 768, h: 1024, alpha: true, focus: { x: 0.52, y: 0.12 }, head, scenario, names, tags: ['scenario-sprite'],
});
const MANIFEST = {
    artVersion: 'test-scenario-sprites',
    assets: [
        sprite('sc-the-lantern-below-martin-crane', 'the-lantern-below', ['Martin Crane']),
        sprite('sc-the-lantern-below-tam-wren', 'the-lantern-below', ['Tam Wren']),
        sprite('sc-the-lantern-below-wrecker-captain', 'the-lantern-below', ['Wrecker Captain']),
        sprite('sc-crown-of-thistles-hill-troll', 'crown-of-thistles', ['Thorn-Collared Hill Troll', 'Hill Troll'], { top: 0.041, h: 0.15 }),
        sprite('sc-crown-of-thistles-wil-harrow', 'crown-of-thistles', ['Wil Harrow'], null),
    ],
};
const index = getArtSearchIndex(MANIFEST);
const installed = new Set([CHAPTER]);

function lanternState() {
    return {
        cast: { 'npc-martin': { id: 'npc-martin', name: 'Martin Crane', sprite: 'bk-art/npc-martin-crane' } },
        party: { active: ['ally-tam'], reserve: [], members: { 'ally-tam': { name: 'Tam Wren' } } },
        battle: { actors: { 'foe-1': { id: 'foe-1', name: 'Wrecker Captain', side: 'foe' } }, enemies: [] },
    };
}
const lantern = { frozen: { scenario: { id: 'the-lantern-below' }, genre: 'cosmic-horror' } };

test('a scenario sprite matches only its own scenario and exact person', () => {
    const scenarioId = 'crown-of-thistles';
    const troll = matchScenarioSprite({ actor: { name: 'Hill Troll' }, scenarioId, installedChapters: installed, index });
    assert.equal(troll?.assetId, 'sc-crown-of-thistles-hill-troll');
    assert.equal(troll.url, 'api/boxes-and-kitties/art/asset/sc-crown-of-thistles-hill-troll');
    assert.equal(matchScenarioSprite({ actor: { name: 'Hill Troll 2' }, scenarioId, installedChapters: installed, index })?.assetId,
        'sc-crown-of-thistles-hill-troll', 'a numbered copy of the same foe keeps the art');
    assert.equal(matchScenarioSprite({ actor: { name: 'Thorn-Collared Hill Troll' }, scenarioId, installedChapters: installed, index })?.assetId,
        'sc-crown-of-thistles-hill-troll');
    assert.equal(matchScenarioSprite({ actor: { name: 'Hill Troll' }, scenarioId: 'the-lantern-below', installedChapters: installed, index }), null,
        'another scenario never borrows it');
    assert.equal(matchScenarioSprite({ actor: { name: 'Troll' }, scenarioId, installedChapters: installed, index }), null,
        'a partial name is not the same person');
    assert.equal(matchScenarioSprite({ actor: { name: 'Hill Troll' }, scenarioId, installedChapters: new Set(), index }), null,
        'nothing matches before its chapter is downloaded');
    assert.equal(matchScenarioSprite({ actor: { name: 'Hill Troll' }, scenarioId, installedChapters: installed, useArtPacks: false, index }), null,
        'nothing matches with downloaded art turned off');
    assert.equal(matchScenarioSprite({ actor: { name: 'Hill Troll' }, scenarioId: null, installedChapters: installed, index }), null,
        'a campaign without a bundled scenario never matches');
});

test('scenario sprites dress the cast, the ally and the elite foe, with their measured heads', () => {
    const art = matchCampaignArt({ campaign: lantern, state: lanternState(), installedChapters: installed, artIndex: index });
    assert.equal(art.actorSprites['cast:npc-martin'], 'api/boxes-and-kitties/art/asset/sc-the-lantern-below-martin-crane',
        'the cast placeholder sprite does not block the scenario art');
    assert.equal(art.actorSprites['party:ally-tam'], 'api/boxes-and-kitties/art/asset/sc-the-lantern-below-tam-wren');
    assert.equal(art.actorSprites['enemy:foe-1'], 'api/boxes-and-kitties/art/asset/sc-the-lantern-below-wrecker-captain');
    assert.deepEqual(art.actorFocus['cast:npc-martin'], { x: 52, y: 12, framing: 'standing', headTop: 5, headH: 14 });

    const crown = { frozen: { scenario: { id: 'crown-of-thistles' }, genre: 'high-fantasy' } };
    const wil = matchCampaignArt({
        campaign: crown,
        state: { cast: { 'npc-wil': { id: 'npc-wil', name: 'Wil Harrow' } } },
        installedChapters: installed,
        artIndex: index,
    });
    assert.deepEqual(wil.actorFocus['cast:npc-wil'], { x: 52, y: 12, framing: 'standing' }, 'without a head box the focus stays as before');
});

test('real art, another scenario and turning downloaded art off keep scenario sprites away', () => {
    const state = lanternState();
    state.cast['npc-martin'].portrait = 'user-data/boxes-and-kitties/art/martin.webp';
    const kept = matchCampaignArt({ campaign: lantern, state, installedChapters: installed, artIndex: index });
    assert.equal(kept.actorSprites['cast:npc-martin'], undefined, 'a real portrait is never replaced');
    assert.ok(kept.actorSprites['party:ally-tam']);

    const off = matchCampaignArt({ campaign: lantern, state: lanternState(), installedChapters: installed, useArtPacks: false, artIndex: index });
    assert.deepEqual(off.actorSprites, {});

    const other = matchCampaignArt({
        campaign: { frozen: { scenario: { id: 'neon-wake' }, genre: 'cyberpunk' } },
        state: lanternState(),
        installedChapters: installed,
        artIndex: index,
    });
    assert.deepEqual(other.actorSprites, {}, 'the same names in another scenario get no scenario art');
});
